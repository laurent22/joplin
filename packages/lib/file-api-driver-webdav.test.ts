const { FileApiDriverWebDav } = require('./file-api-driver-webdav');

describe('file-api-driver-webdav', () => {

	it.each([
		[
			'/remote.php/dav/files/user@mail.com/Joplin/',
			'/remote.php/dav/files/user%40mail.com/Joplin',
			'',
		],
		[
			'/remote.php/dav/files/user@mail.com/Joplin/.lock',
			'/remote.php/dav/files/user%40mail.com/Joplin',
			'.lock',
		],
		[
			'/remote.php/dav/files/user@mail.com/joplin%20files/locks/',
			'/remote.php/dav/files/user%40mail.com/joplin files',
			'locks',
		],
	])('should return relative path even if encoding is different', (async (href: string, relativePath: string, result: string) => {
		const driver = new FileApiDriverWebDav();

		const baseUrl = 'https://use07.thegood.cloud/remote.php/dav/files/user%40mail.com/Joplin';

		expect(driver.hrefToRelativePath_(href, baseUrl, relativePath)).toBe(result);
	}));

});

describe('file-api-driver-webdav put', () => {

	function errorWithCode(message: string, code: number) {
		const error = new Error(message) as Error & { code: number };
		error.code = code;
		return error;
	}

	function driverWithExec(exec: jest.Mock) {
		// put/mkdir only use api().exec() (stat is only needed if MKCOL
		// returns 409, which these tests avoid).
		return new FileApiDriverWebDav({ exec });
	}

	it('should create the parent folder and retry the PUT when the server returns 404', async () => {
		const exec = jest.fn();
		exec.mockRejectedValueOnce(errorWithCode('PUT .resource/abc: File with name /joplin/.resource could not be located (404)', 404));
		exec.mockResolvedValueOnce(undefined); // MKCOL .resource/
		exec.mockResolvedValueOnce(undefined); // Retried PUT

		const driver = driverWithExec(exec);
		await driver.put('.resource/abc', 'content');

		expect(exec).toHaveBeenCalledTimes(3);
		expect(exec.mock.calls[0][0]).toBe('PUT');
		expect(exec.mock.calls[0][1]).toBe('.resource/abc');
		expect(exec.mock.calls[1][0]).toBe('MKCOL');
		expect(exec.mock.calls[1][1]).toBe('.resource/');
		expect(exec.mock.calls[2][0]).toBe('PUT');
		expect(exec.mock.calls[2][1]).toBe('.resource/abc');
	});

	it('should not retry when the PUT fails with an error other than 404 or 409', async () => {
		const exec = jest.fn();
		exec.mockRejectedValueOnce(errorWithCode('PUT .resource/abc: Internal Server Error (500)', 500));

		const driver = driverWithExec(exec);
		await expect(driver.put('.resource/abc', 'content')).rejects.toThrow('500');
		expect(exec).toHaveBeenCalledTimes(1);
	});

	it('should not try to create a parent folder for files at the root', async () => {
		const exec = jest.fn();
		exec.mockRejectedValueOnce(errorWithCode('PUT info.json: Not Found (404)', 404));

		const driver = driverWithExec(exec);
		await expect(driver.put('info.json', 'content')).rejects.toThrow('404');
		expect(exec).toHaveBeenCalledTimes(1);
	});

	it('should throw the error if the retried PUT fails again', async () => {
		const exec = jest.fn();
		exec.mockRejectedValueOnce(errorWithCode('PUT .resource/abc (404)', 404));
		exec.mockResolvedValueOnce(undefined); // MKCOL .resource/
		exec.mockRejectedValueOnce(errorWithCode('PUT .resource/abc (404)', 404));

		const driver = driverWithExec(exec);
		await expect(driver.put('.resource/abc', 'content')).rejects.toThrow('404');
		expect(exec).toHaveBeenCalledTimes(3);
	});

});

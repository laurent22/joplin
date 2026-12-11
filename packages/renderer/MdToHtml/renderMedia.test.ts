import { describe, test, expect } from '@jest/globals';
import renderMedia, { Options } from './renderMedia';

const options: Options = {
	audioPlayerEnabled: true,
	videoPlayerEnabled: true,
	pdfViewerEnabled: true,
	useCustomPdfViewer: false,
	noteId: 'note',
	vendorDir: '',
	theme: {},
};

describe('renderMedia', () => {

	test.each([
		['/resources/abcd.pdf', true],
		['/resources/abcd.PDF', true],
		['/resources/abcd.html', false],
		['/resources/abcd', false],
	])('should only embed a PDF when its file has a .pdf extension: %s', (resourceFullPath, expected) => {
		const html = renderMedia({
			href: ':/abcd',
			resource: { id: 'abcd', mime: 'application/pdf' },
			resourceReady: true,
			resourceFullPath,
		}, options, {});

		expect(html.includes('<object')).toBe(expected);
	});

});

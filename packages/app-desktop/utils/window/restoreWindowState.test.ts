import restoreWindowStateAfterShow from './restoreWindowState';

describe('restoreWindowState', () => {
	test('waits for a hidden window to be shown before restoring its state', () => {
		let visible = false;
		let onShow: (()=> void)|null = null;
		const window = {
			isVisible: jest.fn(() => visible),
			maximize: jest.fn(),
			setFullScreen: jest.fn(),
			once: jest.fn((_event: string, listener: ()=> void) => { onShow = listener; }),
		} as unknown as Parameters<typeof restoreWindowStateAfterShow>[0];

		restoreWindowStateAfterShow(window, { isMaximized: true, isFullScreen: true });
		expect(window.maximize).not.toHaveBeenCalled();
		expect(window.setFullScreen).not.toHaveBeenCalled();

		visible = true;
		if (!onShow) throw new Error('Expected a show listener');
		onShow();
		expect(window.maximize).toHaveBeenCalledTimes(1);
		expect(window.setFullScreen).toHaveBeenCalledWith(true);
	});
});

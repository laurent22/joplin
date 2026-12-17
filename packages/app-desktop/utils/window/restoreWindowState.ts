import type { BrowserWindow } from 'electron';

type WindowState = {
	isMaximized?: boolean;
	isFullScreen?: boolean;
};

export default function restoreWindowStateAfterShow(
	window: Pick<BrowserWindow, 'isVisible'|'maximize'|'setFullScreen'|'once'>,
	state: WindowState,
) {
	const restore = () => {
		if (!window.isVisible()) return;
		if (state.isMaximized) window.maximize();
		if (state.isFullScreen) window.setFullScreen(true);
	};

	if (window.isVisible()) {
		restore();
	} else {
		window.once('show', restore);
	}
}

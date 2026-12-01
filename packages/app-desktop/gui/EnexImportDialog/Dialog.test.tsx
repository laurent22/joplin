import * as React from 'react';
import * as ReactDom from 'react-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import shim from '@joplin/lib/shim';
import EnexImportDialog from './Dialog';

// The dialog renders through a portal, jsdom has no modal dialog support, and DialogTitle relies on
// the React global the app bundle provides.
shim.setReactDom(ReactDom);
(globalThis as unknown as { React: typeof React }).React = React;
HTMLDialogElement.prototype.showModal = function() { this.open = true; };
HTMLDialogElement.prototype.close = function() { this.open = false; };

const renderDialog = (askWebClips: boolean, updateEarlierImport = false) => {
	const onClose = jest.fn();
	render(
		<EnexImportDialog
			themeId={1}
			dispatch={jest.fn()}
			askWebClips={askWebClips}
			webClipsAsHtml={false}
			updateEarlierImport={updateEarlierImport}
			onClose={onClose}
		/>,
	);
	return onClose;
};

describe('EnexImportDialog/Dialog', () => {
	test('should only ask about web clips for Markdown imports', () => {
		renderDialog(false);
		expect(screen.queryByLabelText('Import as HTML')).toBeNull();
		expect(screen.getByLabelText('Update notes from an earlier import')).toBeTruthy();
	});

	test('should return the choices when importing', () => {
		const onClose = renderDialog(true);
		fireEvent.click(screen.getByLabelText('Import as HTML'));
		fireEvent.click(screen.getByLabelText('Update notes from an earlier import'));
		fireEvent.click(screen.getByText('Import'));
		expect(onClose).toHaveBeenCalledWith({ webClipsAsHtml: true, updateEarlierImport: true });
	});

	test('should use the preset options as initial values', () => {
		const onClose = renderDialog(false, true);
		fireEvent.click(screen.getByText('Import'));
		expect(onClose).toHaveBeenCalledWith({ webClipsAsHtml: false, updateEarlierImport: true });
	});

	test('should return null when cancelled', () => {
		const onClose = renderDialog(true);
		fireEvent.click(screen.getByText('Cancel'));
		expect(onClose).toHaveBeenCalledWith(null);
	});
});

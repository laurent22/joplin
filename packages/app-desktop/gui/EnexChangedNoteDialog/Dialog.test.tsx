import * as React from 'react';
import * as ReactDom from 'react-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import shim from '@joplin/lib/shim';
import EnexChangedNoteDialog from './Dialog';

// Duplicated from EnexImportDialog/Dialog.test.tsx: jsdom has no modal dialog support, and
// DialogTitle relies on the React global the app bundle provides.
shim.setReactDom(ReactDom);
(globalThis as unknown as { React: typeof React }).React = React;
HTMLDialogElement.prototype.showModal = function() { this.open = true; };
HTMLDialogElement.prototype.close = function() { this.open = false; };

const renderDialog = (joplinBody = 'one\nmine\nthree\n', importedBody = 'one\ntheirs\nthree\n') => {
	const onClose = jest.fn();
	render(
		<EnexChangedNoteDialog
			themeId={1}
			dispatch={jest.fn()}
			title="My note"
			joplinBody={joplinBody}
			importedBody={importedBody}
			onClose={onClose}
		/>,
	);
	return onClose;
};

describe('EnexChangedNoteDialog/Dialog', () => {
	test('should mark removed and added lines', () => {
		renderDialog();
		expect(screen.getByText('mine').closest('.removed')).toBeTruthy();
		expect(screen.getByText('theirs').closest('.added')).toBeTruthy();
		expect(screen.getByText('one').closest('.same')).toBeTruthy();
	});

	test('should mark every line of a multi-line change', () => {
		renderDialog('one\nmine 1\n\nmine 2\nthree\n', 'one\nthree\n');
		expect([...document.querySelectorAll('.removed')].map(e => e.textContent)).toEqual(['mine 1', '', 'mine 2']);
	});

	test('should return the action and the apply-to-all choice', () => {
		const onClose = renderDialog();
		fireEvent.click(screen.getByLabelText('Do the same for all remaining notes'));
		fireEvent.click(screen.getByText('Keep both'));
		expect(onClose).toHaveBeenCalledWith({ action: 'both', applyToAll: true });
	});

	test.each([
		['Keep Joplin version', 'keep'],
		['Use re-imported version', 'overwrite'],
	])('should return %s', (label, action) => {
		const onClose = renderDialog();
		fireEvent.click(screen.getByText(label));
		expect(onClose).toHaveBeenCalledWith({ action, applyToAll: false });
	});

	test('should keep the Joplin version when escape is pressed', () => {
		const onClose = renderDialog();
		// Escape makes the browser fire cancel and then close, which jsdom doesn't do
		const dialog = document.querySelector('dialog');
		fireEvent(dialog, new Event('cancel', { cancelable: true }));
		fireEvent(dialog, new Event('close'));
		expect(onClose).toHaveBeenCalledWith({ action: 'keep', applyToAll: false });
	});
});

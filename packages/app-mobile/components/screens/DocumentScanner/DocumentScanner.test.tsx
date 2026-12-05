import * as React from 'react';
import Note from '@joplin/lib/models/Note';
import Tag from '@joplin/lib/models/Tag';
import NavService from '@joplin/lib/services/NavService';
import shim from '@joplin/lib/shim';
import { fireEvent, render, screen, waitFor } from '../../../utils/testing/testingLibrary';
import createMockReduxStore from '../../../utils/testing/createMockReduxStore';
import TestProviderStack from '../../testing/TestProviderStack';
import { setQrCodeData, startCamera, takePhoto } from '../../CameraView/utils/testing';
import DocumentScanner from './DocumentScanner';

describe('DocumentScanner', () => {
	afterEach(() => jest.restoreAllMocks());

	test.each([{ codes: [] }, { codes: ['0DS', 'Second code'] }])('saves photo links followed by selected codes: $codes', async ({ codes }) => {
		jest.spyOn(shim, 'createResourceFromPath').mockResolvedValue({ id: 'photo' });
		const save = jest.spyOn(Note, 'save').mockResolvedValue({ id: 'note' });
		const showError = jest.spyOn(shim, 'showErrorDialog').mockResolvedValue(undefined);
		jest.spyOn(Tag, 'setNoteTagsByTitles').mockResolvedValue(undefined);
		const navigate = jest.spyOn(NavService, 'go').mockResolvedValue(false);

		render(<TestProviderStack store={createMockReduxStore()}><DocumentScanner/></TestProviderStack>);
		startCamera();
		await takePhoto();

		for (const code of codes) {
			setQrCodeData(code);
			fireEvent.press(await screen.findByRole('button', { name: 'QR Code' }));
			fireEvent.press(await screen.findByRole('button', { name: 'Add to note' }));
		}

		const next = screen.getByRole('button', { name: 'Next' });
		await waitFor(() => expect(next).toBeEnabled());
		fireEvent.press(next);
		const createNote = await screen.findByRole('button', { name: 'Create note' });
		if (codes.length) {
			save.mockRejectedValueOnce(new Error('Save failed'));
			fireEvent.press(createNote);
			await waitFor(() => expect(showError).toHaveBeenCalled());
		}
		fireEvent.press(createNote);
		await waitFor(() => expect(navigate).toHaveBeenCalled());
		expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
			body: ['![Photo 1](:/photo)', ...codes].join('\n\n'),
		}));
	});
});

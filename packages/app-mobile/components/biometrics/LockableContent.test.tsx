import * as React from 'react';
import { Text } from 'react-native';
import { describe, test, expect, jest } from '@jest/globals';
import { fireEvent, render, screen } from '../../utils/testing/testingLibrary';
import TestProviderStack from '../testing/TestProviderStack';
import createMockReduxStore from '../../utils/testing/createMockReduxStore';
import Modal from '../Modal';
import LockableContent from './LockableContent';
import TextInputDialog from '../DialogManager/TextInputDialog';
import { DialogType, TextInputDialogData } from '../DialogManager/types';

const store = createMockReduxStore();

interface WrapperProps {
	locked: boolean;
	onClose?: ()=> void;
	children: React.ReactNode;
}

const LockableModal: React.FC<WrapperProps> = props => {
	return <TestProviderStack store={store}>
		<LockableContent locked={props.locked}>
			<Modal visible={true} onClose={props.onClose ?? null}>
				{props.children}
			</Modal>
		</LockableContent>
	</TestProviderStack>;
};

describe('LockableContent', () => {
	test.each([
		[false, true],
		[true, false],
	])('when locked is %s, a native modal should be visible: %s', (locked, expectedVisible) => {
		const onClose = jest.fn();
		render(<LockableModal locked={locked} onClose={onClose}><Text>Modal content</Text></LockableModal>);

		expect(!!screen.queryByText('Modal content')).toBe(expectedVisible);
		expect(onClose).not.toHaveBeenCalled();
	});

	test('should keep the text of a prompt after the app has been locked and unlocked', () => {
		const dialog: TextInputDialogData = {
			type: DialogType.TextInput,
			key: 'test',
			message: 'Prompt',
			initialValue: 'initial',
			onSubmit: jest.fn(),
			onDismiss: jest.fn(),
		};
		const renderDialog = (locked: boolean) => (
			<LockableModal locked={locked}>
				<TextInputDialog dialog={dialog} containerStyle={{}} themeId={1}/>
			</LockableModal>
		);

		const view = render(renderDialog(false));
		fireEvent.changeText(screen.getByDisplayValue('initial'), 'edited');

		view.rerender(renderDialog(true));
		expect(screen.queryByText('Prompt')).toBeNull();

		view.rerender(renderDialog(false));
		expect(screen.getByDisplayValue('edited')).toBeTruthy();
	});
});

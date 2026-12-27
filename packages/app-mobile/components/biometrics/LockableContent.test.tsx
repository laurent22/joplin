import * as React from 'react';
import { Text } from 'react-native';
import { describe, test, expect, jest } from '@jest/globals';
import { render, screen } from '../../utils/testing/testingLibrary';
import TestProviderStack from '../testing/TestProviderStack';
import createMockReduxStore from '../../utils/testing/createMockReduxStore';
import Modal from '../Modal';
import LockableContent from './LockableContent';

const store = createMockReduxStore();

describe('LockableContent', () => {
	test.each([
		[false, true],
		[true, false],
	])('when locked is %s, a native modal should be visible: %s', (locked, expectedVisible) => {
		const onClose = jest.fn();
		render(
			<TestProviderStack store={store}>
				<LockableContent locked={locked}>
					<Modal visible={true} onClose={onClose}>
						<Text>Modal content</Text>
					</Modal>
				</LockableContent>
			</TestProviderStack>,
		);

		expect(!!screen.queryByText('Modal content')).toBe(expectedVisible);
		expect(onClose).not.toHaveBeenCalled();
	});
});

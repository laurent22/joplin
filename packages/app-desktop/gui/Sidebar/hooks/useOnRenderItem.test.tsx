import * as React from 'react';
import { render } from '@testing-library/react';
import { Provider } from 'react-redux';
import { legacy_createStore as createStore } from 'redux';
import useOnRenderItem from './useOnRenderItem';
import { ListItemType } from '../types';

const mockStore = createStore(() => ({
	selectedFolderId: '',
	selectedNoteIds: [] as string[],
	notesParentType: 'Folder',
	searches: [] as unknown[],
	selectedSearchId: '',
	selectedTagId: '',
	sidebarVisibility: true,
	settings: {},
}));

const TestHarness = ({ selectedIndex }: { selectedIndex: number }) => {
	const containerRef = React.useRef<HTMLDivElement>(null);
	const renderItem = useOnRenderItem({
		dispatch: jest.fn(),
		themeId: 1,
		plugins: {},
		shares: [],
		folders: [],
		collapsedFolderIds: [],
		containerRef,
		selectedIndex,
		selectedIndexes: [selectedIndex],
		listItems: [
			{
				key: 'all-notes',
				label: 'All notes',
				depth: 1,
				hasChildren: false,
				kind: ListItemType.AllNotes,
			},
		],
	});

	return (
		<div ref={containerRef} className="item-list">
			{renderItem(
				{
					key: 'all-notes',
					label: 'All notes',
					depth: 1,
					hasChildren: false,
					kind: ListItemType.AllNotes,
				},
				0,
			)}
		</div>
	);
};

describe('useOnRenderItem', () => {
	test('does not focus the selected sidebar item on initial startup when focus was never in the sidebar', () => {
		const hasFocusSpy = jest.spyOn(document, 'hasFocus').mockReturnValue(true);
		try {
			const { container } = render(
				<Provider store={mockStore}>
					<TestHarness selectedIndex={0} />
				</Provider>,
			);
			const treeItem = container.querySelector('[role="treeitem"]');
			expect(treeItem).not.toBeNull();
			expect(document.activeElement).toBe(document.body);
		} finally {
			hasFocusSpy.mockRestore();
		}
	});
});

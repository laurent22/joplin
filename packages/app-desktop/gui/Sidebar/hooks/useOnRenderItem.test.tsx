import * as React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { blur, focus } from '@joplin/lib/utils/focusHandler';
import { ListItem, ListItemType } from '../types';
import useOnRenderItem from './useOnRenderItem';

const createTestItems = (): ListItem[] => [
	{
		kind: ListItemType.AllNotes,
		label: 'All notes',
		key: 'all-notes',
		depth: 2,
		hasChildren: false,
	},
	{
		kind: ListItemType.Spacer,
		label: '',
		key: 'spacer-1',
		depth: 1,
		hasChildren: false,
	},
];

interface HarnessProps {
	selectedIndex: number;
	items: ListItem[];
}

const SidebarFocusHarness: React.FC<HarnessProps> = ({ selectedIndex, items }) => {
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
		listItems: items,
	});

	const currentItem = items[selectedIndex];
	const rendered = renderItem(currentItem, selectedIndex);
	const itemRef = 'anchorRef' in rendered.props ? rendered.props.anchorRef : rendered.props.containerRef;

	return (
		<div>
			<div ref={containerRef} className='item-list'>
				<div
					key={currentItem.key}
					role='treeitem'
					tabIndex={0}
					data-testid={`item-${currentItem.key}`}
					ref={itemRef}
				>
					{currentItem.label}
				</div>
			</div>
			<button type='button' data-testid='outside-button'>Outside</button>
			<div data-testid='outside-blank'>Blank</div>
		</div>
	);
};

describe('useOnRenderItem', () => {
	beforeEach(() => {
		// jsdom defaults document.hasFocus() to false, unlike a focused app window.
		jest.spyOn(document, 'hasFocus').mockReturnValue(true);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	test('does not steal focus on initial mount when document.activeElement is body', () => {
		const items = createTestItems();
		render(<SidebarFocusHarness selectedIndex={0} items={items} />);

		expect(document.activeElement).toBe(document.body);
	});

	test('restores focus when sidebar had focus and virtualized item unmounts', () => {
		const items = createTestItems();
		const { getByTestId, rerender } = render(<SidebarFocusHarness selectedIndex={0} items={items} />);

		const firstItem = getByTestId('item-all-notes');
		focus('test', firstItem);
		fireEvent.focusIn(firstItem);
		expect(document.activeElement).toBe(firstItem);

		// Simulate previously focused node being removed from DOM before new item mounts.
		blur('test', firstItem);
		expect(document.activeElement).toBe(document.body);

		rerender(<SidebarFocusHarness selectedIndex={1} items={items} />);

		expect(document.activeElement).toBe(getByTestId('item-spacer-1'));
	});

	test('does not steal focus after user clicks or focuses outside the sidebar', () => {
		const items = createTestItems();
		const { getByTestId, rerender } = render(<SidebarFocusHarness selectedIndex={0} items={items} />);

		const firstItem = getByTestId('item-all-notes');
		focus('test', firstItem);
		fireEvent.focusIn(firstItem);

		const outsideButton = getByTestId('outside-button');
		focus('test', outsideButton);
		fireEvent.focusIn(outsideButton);

		blur('test', outsideButton);
		expect(document.activeElement).toBe(document.body);

		rerender(<SidebarFocusHarness selectedIndex={1} items={items} />);
		expect(document.activeElement).toBe(document.body);

		// Also check pointerdown on a non-focusable area outside the sidebar.
		const secondItem = getByTestId('item-spacer-1');
		focus('test', secondItem);
		fireEvent.focusIn(secondItem);
		fireEvent(getByTestId('outside-blank'), new Event('pointerdown', { bubbles: true }));
		blur('test', secondItem);

		rerender(<SidebarFocusHarness selectedIndex={0} items={items} />);
		expect(document.activeElement).toBe(document.body);
	});
});

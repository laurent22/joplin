import * as React from 'react';
import { act, render } from '@testing-library/react';
import ItemList from './ItemList';

interface TestItem {
	id: string;
	label: string;
}

describe('ItemList', () => {
	test('does not scroll down when already at top (scrollTop === 0) and itemIndex <= firstVisibleIndex', () => {
		const listRef = React.createRef<ItemList<TestItem>>();
		const items: TestItem[] = Array.from({ length: 20 }, (_, i) => ({ id: `item-${i}`, label: `Item ${i}` }));

		render(
			<ItemList<TestItem>
				ref={listRef}
				items={items}
				itemHeight={25}
				style={{ height: 100 }}
				itemRenderer={(item: TestItem) => <div key={item.id}>{item.label}</div>}
			/>,
		);

		act(() => {
			listRef.current!.setState({ topItemIndex: 1, bottomItemIndex: 4 });
		});

		expect(listRef.current!.offsetScroll()).toBe(0);
		expect(listRef.current!.firstVisibleIndex).toBe(1);

		listRef.current!.makeItemIndexVisible(1);
		expect(listRef.current!.offsetScroll()).toBe(0);
	});

	test('scrolls down when an item below the visible viewport is requested', () => {
		const listRef = React.createRef<ItemList<TestItem>>();
		const items: TestItem[] = Array.from({ length: 20 }, (_, i) => ({ id: `item-${i}`, label: `Item ${i}` }));

		render(
			<ItemList<TestItem>
				ref={listRef}
				items={items}
				itemHeight={25}
				style={{ height: 100 }}
				itemRenderer={(item: TestItem) => <div key={item.id}>{item.label}</div>}
			/>,
		);

		listRef.current!.makeItemIndexVisible(10);
		expect(listRef.current!.offsetScroll()).toBeGreaterThan(0);
	});
});

import * as React from 'react';
import { act, render } from '@testing-library/react';
import ItemList from './ItemList';

interface TestItem {
	id: string;
}

const createItems = (count: number): TestItem[] => {
	const items: TestItem[] = [];
	for (let i = 0; i < count; i++) {
		items.push({ id: `item-${i}` });
	}
	return items;
};

describe('ItemList', () => {
	test('does not scroll when container height is zero', () => {
		const listRef = React.createRef<ItemList<TestItem>>();
		const items = createItems(20);

		render(
			<ItemList
				ref={listRef}
				style={{ height: 0 }}
				itemHeight={30}
				items={items}
				itemRenderer={(item) => <div key={item.id}>{item.id}</div>}
			/>,
		);

		act(() => {
			listRef.current.makeItemIndexVisible(1);
		});

		expect(listRef.current.container.scrollTop).toBe(0);
	});

	test('keeps item at top visible without scrolling when height is measured', () => {
		const listRef = React.createRef<ItemList<TestItem>>();
		const items = createItems(20);

		render(
			<ItemList
				ref={listRef}
				style={{ height: 300 }}
				itemHeight={30}
				items={items}
				itemRenderer={(item) => <div key={item.id}>{item.id}</div>}
			/>,
		);

		act(() => {
			listRef.current.makeItemIndexVisible(1);
		});

		expect(listRef.current.container.scrollTop).toBe(0);
	});

	test('scrolls to bring an item below the viewport into view', () => {
		const listRef = React.createRef<ItemList<TestItem>>();
		const items = createItems(20);

		render(
			<ItemList
				ref={listRef}
				style={{ height: 150 }}
				itemHeight={30}
				items={items}
				itemRenderer={(item) => <div key={item.id}>{item.id}</div>}
			/>,
		);

		act(() => {
			listRef.current.makeItemIndexVisible(10);
		});

		// Item 10 ends at y = 330; with viewport height 150, scrollTop should be 180.
		expect(listRef.current.container.scrollTop).toBe(180);
	});
});

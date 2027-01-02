import { EditorView } from '@codemirror/view';
import { tableSourceAt } from './tableIndex';
import { CellLocation } from '../../../utils/markdown/tableUtils';

export const tableContainerClass = 'cm-tw';
export const cellTextClass = 'cm-tw-text';

export const getContainerFrom = (view: EditorView, container: Element) => {
	try {
		return view.posAtDOM(container);
	} catch (_error) {
		return -1;
	}
};

export const tableContainers = (view: EditorView) => {
	return view.contentDOM.querySelectorAll<HTMLElement>(`.${tableContainerClass}`);
};

export const tableSourceForContainer = (view: EditorView, container: Element) => {
	return tableSourceAt(view.state, getContainerFrom(view, container));
};

export const findTableContainer = (view: EditorView, tableFrom: number) => {
	for (const container of tableContainers(view)) {
		if (getContainerFrom(view, container) === tableFrom) return container;
	}
	return null;
};

export const cellElementAt = (container: Element, { row, column }: CellLocation) => {
	return container.querySelector('table')?.rows[row]?.cells[column] ?? null;
};

export const findTableCell = (view: EditorView, tableFrom: number, location: CellLocation) => {
	const container = findTableContainer(view, tableFrom);
	return container && cellElementAt(container, location);
};

// Shared by successive widgets for the same table to carry height and horizontal scroll
// across rebuilds, including history and direct document edits. CodeMirror asks for the
// replacement's height and builds its DOM before removing the old widget.
export class TableWidgetState {
	public scrollLeft = 0;
	private height = -1;
	private pending: HTMLElement | null = null;
	private observers = new WeakMap<HTMLElement, ResizeObserver>();

	public get estimate() {
		// A newly mounted table may have wrapped differently since it was last visible.
		if (this.pending) this.measure(this.pending);
		return this.height;
	}

	private measure(container: HTMLElement) {
		const height = container.offsetHeight;
		if (height <= 0) return;
		this.height = height;
		if (this.pending === container) this.pending = null;
	}

	public observe(container: HTMLElement) {
		this.pending = container;
		const win = container.ownerDocument.defaultView!;
		if (win.ResizeObserver) {
			const observer = new win.ResizeObserver(() => this.measure(container));
			observer.observe(container, { box: 'border-box' });
			this.observers.set(container, observer);
		} else {
			win.requestAnimationFrame(() => {
				if (this.pending === container) this.measure(container);
			});
		}
	}

	public stopObserving(container: HTMLElement) {
		this.scrollLeft = container.scrollLeft;
		this.measure(container);
		if (this.pending === container) this.pending = null;
		this.observers.get(container)?.disconnect();
		this.observers.delete(container);
	}
}

export const isTouchDevice = (view: EditorView) => !!view.dom.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)').matches;

import { DOMParser as ProseMirrorDomParser } from 'prosemirror-model';
import { EditorView } from 'prosemirror-view';
import schema from '../schema';
import { EditorState, Plugin } from 'prosemirror-state';

export type PluginList = Plugin[]|(Plugin|Plugin[])[];

interface Options {
	parent?: HTMLElement;
	html: string;
	plugins?: PluginList;
}

const createTestEditor = ({ html, parent = null, plugins = [] }: Options) => {
	if (parent === null) {
		// Create a test parent -- some code adds tooltips, etc to view.dom.parent.
		parent = document.createElement('div');
	}

	const htmlDocument = new DOMParser().parseFromString(html, 'text/html');
	const proseMirrorDocument = ProseMirrorDomParser.fromSchema(schema).parse(htmlDocument);
	return new EditorView(parent, {
		state: EditorState.create({
			doc: proseMirrorDocument,
			plugins: plugins.flat(),
			schema,
		}),
	});
};

const mockEditorScroll = (editor: EditorView, top: number, bottom: number) => {
	const coordsSpy = jest.spyOn(editor, 'coordsAtPos').mockReturnValue({ top, bottom, left: 0, right: 0 });
	const scrollSpy = jest.spyOn(window, 'scrollBy').mockImplementation(() => {});
	return { coordsSpy, scrollSpy };
};

export const withMockedEditorScroll = (editor: EditorView, top: number, bottom: number, run: (spies: ReturnType<typeof mockEditorScroll>)=> void) => {
	const spies = mockEditorScroll(editor, top, bottom);
	try {
		run(spies);
	} finally {
		spies.coordsSpy.mockRestore();
		spies.scrollSpy.mockRestore();
		editor.destroy();
	}
};

export default createTestEditor;

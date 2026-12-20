import { Facet } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { RenderedContentContext } from '../types';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import getUrlAtPosition from '../../links/utils/getUrlAtPosition';
import openLink from '../../links/utils/openLink';
import { linkDestination } from './cellText';

export const tableContextFacet = Facet.define<RenderedContentContext, RenderedContentContext | null>({
	combine: values => values[0] ?? null,
});

export const isLinkClick = (view: EditorView, event: MouseEvent) => {
	const settings = view.state.facet(editorSettingsFacet);
	return event.button === 0 && (settings?.preferMacShortcuts ? event.metaKey : event.ctrlKey);
};

// Resolved against the root so reference links and footnotes can use definitions outside the table.
export const followLinkAt = (view: EditorView, pos: number) => {
	const context = view.state.facet(tableContextFacet);
	const url = context && getUrlAtPosition(pos, syntaxTree(view.state), view.state);
	if (!url) return false;
	openLink(linkDestination(url.url), view, link => context.openLink(link));
	return true;
};


// "noscript" is included because its content is parsed differently by DOMParser and by the page, so it could be used
// to hide elements from the checks below.
const disallowedElements = 'style, script, noscript, base, link, meta, embed, frame, frameset';

const parseUrl = (url: string) => {
	try {
		return new URL(url);
	} catch {
		return null;
	}
};

const isAllowedEmbed = (element: Element) => {
	if (element.tagName.toLowerCase() === 'iframe') {
		return !element.hasAttribute('srcdoc') && parseUrl(element.getAttribute('src'))?.protocol === 'https:';
	}

	return element.getAttribute('type') === 'application/pdf'
		&& !!parseUrl(element.getAttribute('data'))?.pathname.toLowerCase().endsWith('.pdf');
};

// Whiteboard cards render into the main document, not the isolated note-viewer
// iframe, so a note's <style> would reach the app chrome, and a local page in a
// frame would have access to Node. Only the embeds created by the renderer
// (YouTube and PDF) are kept. Inline style="" attributes are kept too as they
// only affect the card itself.
const stripUnsafeHtml = (html: string) => {
	if (!html) return html;

	const doc = new DOMParser().parseFromString(html, 'text/html');
	for (const element of Array.from(doc.querySelectorAll(disallowedElements))) {
		element.remove();
	}
	for (const element of Array.from(doc.querySelectorAll('iframe, object'))) {
		if (!isAllowedEmbed(element)) element.remove();
	}
	return doc.body.innerHTML;
};

export default stripUnsafeHtml;

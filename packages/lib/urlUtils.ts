import { rtrimSlashes, toFileProtocolPath } from './path-utils';
import { urlDecode } from './string-utils';

export const hash = (url: string) => {
	const s = url.split('#');
	if (s.length <= 1) return '';
	return s[s.length - 1];
};

export const urlWithoutPath = (url: string) => {
	const parsed = new URL(url);
	return `${parsed.protocol}//${parsed.host}`;
};

export const urlProtocol = (url: string) => {
	if (!url) return '';

	let parsed;
	try {
		parsed = new URL(url);
	} catch (error) {
		// Match the NodeJS url.parse behavior in the case of an invalid URL:
		return null;
	}
	return parsed.protocol;
};

export const prependBaseUrl = (url: string, baseUrl: string) => {
	baseUrl = rtrimSlashes(baseUrl).trim(); // All the code below assumes that the baseUrl does not end up with a slash
	url = url.trim();

	if (!url) url = '';
	if (!baseUrl) return url;
	if (url.indexOf('#') === 0) return url; // Don't prepend if it's a local anchor
	if (urlProtocol(url)) return url; // Don't prepend the base URL if the URL already has a scheme

	if (url.length >= 2 && url.indexOf('//') === 0) {
		// If it starts with // it's a protcol-relative URL
		return urlProtocol(baseUrl) + url;
	} else if (url && url[0] === '/') {
		// If it starts with a slash, it's an absolute URL so it should be relative to the domain (and not to the full baseUrl)
		return urlWithoutPath(baseUrl) + url;
	} else {
		return baseUrl + (url ? `/${url}` : '');
	}
};


const resourceRegex = /^(joplin:\/\/|:\/)([0-9a-zA-Z]{32})(|#[^\s]*)(|\s".*?")$/;

export const isResourceUrl = (url: string) => {
	return !!url.match(resourceRegex);
};

export const parseResourceUrl = (url: string) => {
	if (!isResourceUrl(url)) return null;

	const match = url.match(resourceRegex);

	const itemId = match[2];
	let hash = match[3].trim();

	// In general we want the hash to be decoded so that non-alphabetical languages
	// appear as-is without being encoded with %.
	// Fixes https://github.com/laurent22/joplin/issues/1870
	if (hash) hash = urlDecode(hash.substr(1)); // Remove the first #

	return {
		itemId: itemId,
		hash: hash,
	};
};

export const fileUrlToResourceUrl = (fileUrl: string, resourceDir: string, os: string|null = null) => {
	let resourceDirUrl = toFileProtocolPath(resourceDir, os);
	if (!resourceDirUrl.endsWith('/')) {
		resourceDirUrl += '/';
	}

	if (fileUrl.startsWith(resourceDirUrl)) {
		let result = fileUrl.substring(resourceDirUrl.length);
		// Remove the timestamp parameter, keep the hash.
		result = result.replace(/\?t=\d+(#.*)?$/, '$1');
		// Remove the file extension.
		result = result.replace(/\.[a-z0-9]+(#.*)?$/, '$1');
		result = `joplin://${result}`;

		if (isResourceUrl(result)) {
			return result;
		}
	}

	return null;
};

const isLineTerminator = (c: string) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';

// Same matches as the regex `opener(.*?)closer` with the global flag, where closer is a character, or a newline or the
// end of the text when null. The regex takes quadratic time, because when no closer follows an opener on the same
// line it is retried from every later opener, none of which can match either.
const findLinkTargets = (text: string, opener: string, closer: string | null) => {
	const output: string[] = [];
	let index = 0;

	while ((index = text.indexOf(opener, index)) !== -1) {
		let end = index + opener.length;
		while (end < text.length && text[end] !== closer && !isLineTerminator(text[end])) end++;

		const isClosed = closer ? text[end] === closer : end === text.length || text[end] === '\n';
		if (isClosed) output.push(text.substring(index + opener.length, end));
		index = isClosed ? end + 1 : end;
	}

	return output;
};

// Same matches as `/<tag[\s\S]*?attribute=["']:\/([a-zA-Z0-9]{32})["'][\s\S]*?>/gi`, in linear time for the same
// reason: when no such attribute and closing bracket follow one tag, they do not follow any later tag either.
const findHtmlResourceIds = (text: string, tagName: string, attributeName: string) => {
	const tagRegex = new RegExp(`<${tagName}`, 'gi');
	const attributeRegex = new RegExp(`${attributeName}=["']:\\/([a-zA-Z0-9]{32})["']`, 'gi');
	const output: string[] = [];
	let tag: RegExpExecArray | null;

	while ((tag = tagRegex.exec(text)) !== null) {
		const tagEnd = text.indexOf('>', tag.index + tag[0].length);
		if (tagEnd === -1) break;

		attributeRegex.lastIndex = tag.index + tag[0].length;
		const attribute = attributeRegex.exec(text);
		if (!attribute) break;
		if (attribute.index + attribute[0].length > tagEnd) {
			tagRegex.lastIndex = tagEnd + 1;
			continue;
		}

		output.push(attribute[1]);
		tagRegex.lastIndex = tagEnd + 1;
	}

	return output;
};

export const extractResourceUrls = (text: string) => {
	const output = [];

	// Standard [link](...)-style links, then reference links
	const linkTargets = findLinkTargets(text, '](', ')').concat(findLinkTargets(text, ']:', null));
	for (const linkTarget of linkTargets) {
		const resourceUrlInfo = parseResourceUrl(linkTarget.trim());
		if (resourceUrlInfo) output.push(resourceUrlInfo);
	}

	const htmlResourceIds = findHtmlResourceIds(text, 'img', 'src').concat(findHtmlResourceIds(text, 'a', 'href'));
	for (const itemId of htmlResourceIds) {
		output.push({ itemId, hash: '' });
	}

	return output;
};

export const objectToQueryString = (query: Record<string, string>) => {
	if (!query) return '';

	let queryString = '';
	const s = [];
	for (const k in query) {
		if (!query.hasOwnProperty(k)) continue;
		s.push(`${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`);
	}
	queryString = s.join('&');

	return queryString;
};


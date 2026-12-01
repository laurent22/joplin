import * as resourceUtils from './resourceUtils';
import { createEnMediaResolver, cssValue, EnCrypt, enCryptToText, ExtractedTask, richLinkFromStyle, taskDetails } from './import-enex-md-gen';
import htmlUtils from './htmlUtils';
import { AllHtmlEntities } from 'html-entities';
import { fixAttributes } from '@joplin/utils/html';
import { ResourceEntity } from './services/database/types';
import { EnexConversionStats } from './import-enex-report';
const stringToStream = require('string-to-stream');

const htmlentities = new AllHtmlEntities().encode;

type Attributes = Record<string, string>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- sax stream node objects are untyped (fork-sax has no .d.ts)
type SaxNode = any;

const addResourceTag = (lines: string[], resource: ResourceEntity, attributes: Attributes): string[] => {
	attributes = fixAttributes(attributes);

	// Note: refactor to use Resource.markdownTag
	if (!attributes.alt) attributes.alt = resource.title;
	if (!attributes.alt) attributes.alt = resource.filename;
	if (!attributes.alt) attributes.alt = '';

	const src = `:/${resource.id}`;

	if (resourceUtils.isImageMimeType(resource.mime)) {
		lines.push(resourceUtils.imgElement({ src, attributes }));
	} else if (resource.mime === 'audio/x-m4a') {
		// TODO: once https://github.com/laurent22/joplin/issues/1794 is resolved,
		// come back to this and make sure it works.
		lines.push(resourceUtils.audioElement({
			src,
			alt: attributes.alt,
			id: resource.id,
		}));
	} else {
		// TODO: figure out what other mime types can be handled more gracefully
		lines.push(resourceUtils.attachmentElement({
			src,
			attributes,
			id: resource.id,
		}));
	}

	return lines;
};

const attributeToLowerCase = (node: SaxNode): Attributes => {
	if (!node.attributes) return {};
	const output: Attributes = {};
	for (const n in node.attributes) {
		if (!node.attributes.hasOwnProperty(n)) continue;
		output[n.toLowerCase()] = node.attributes[n];
	}
	return output;
};

// Splits at the semicolons outside quotes and parentheses, which data URLs contain
const splitStyleDeclarations = (style: string) => {
	const declarations: string[] = [];
	let start = 0;
	let depth = 0;
	let quote = '';
	for (let i = 0; i < style.length; i++) {
		const c = style[i];
		if (quote) {
			if (c === quote) quote = '';
		} else if (c === '"' || c === '\'') {
			quote = c;
		} else if (c === '(') {
			depth++;
		} else if (c === ')') {
			depth = Math.max(0, depth - 1);
		} else if (c === ';' && !depth) {
			declarations.push(style.substring(start, i));
			start = i + 1;
		}
	}
	declarations.push(style.substring(start));
	return declarations;
};

const evernoteOnlyAttributes = ['lang', 'accesskey', 'tabindex'];

// Evernote's custom properties, such as --en-codeblock, mean nothing outside Evernote
const withoutEvernoteAttributes = (attributes: Attributes) => {
	const output: Attributes = {};
	for (const [name, value] of Object.entries(attributes ?? {})) {
		if (evernoteOnlyAttributes.includes(name.toLowerCase())) continue;
		if (name.toLowerCase() === 'style') {
			const declarations = splitStyleDeclarations(value).filter(d => !/^\s*-{1,2}(en|evernote)-/i.test(d));
			if (declarations.every(d => !d.trim())) continue;
			output[name] = declarations.join(';');
		} else {
			output[name] = value;
		}
	}
	return output;
};

interface Section {
	type: 'text';
	lines: string[];
	parent: Section | null;
}

interface EnexXmlToHtmlResult {
	content: Section;
	resources: ResourceEntity[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- stream-to-stream output is untyped
const enexXmlToHtml_ = (stream: any, resources: ResourceEntity[], tasks: ExtractedTask[], stats: EnexConversionStats): Promise<EnexXmlToHtmlResult> => {
	const { remainingResources, resolveEnMedia } = createEnMediaResolver(resources);

	return new Promise((resolve) => {
		const options = {};
		const strict = false;
		const saxStream = require('@joplin/fork-sax').createStream(strict, options);

		const section: Section = {
			type: 'text',
			lines: [],
			parent: null,
		};

		// Depth inside an Evernote task group or rich link, whose content is replaced
		let skipDepth = 0;
		let enCrypt: EnCrypt = null;

		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- sax error is untyped
		saxStream.on('error', (e: any) => {
			console.warn(e);
		});


		saxStream.on('text', (text: string) => {
			if (skipDepth) return;
			if (enCrypt) {
				enCrypt.data += text;
				return;
			}
			section.lines.push(htmlentities(text));
		});

		saxStream.on('opentag', function(node: SaxNode) {
			if (skipDepth) {
				skipDepth++;
				return;
			}

			const tagName = node.name.toLowerCase();
			const attributesStr = resourceUtils.attributesToStr(withoutEvernoteAttributes(node.attributes));
			const nodeAttributes = attributeToLowerCase(node);
			const richLink = richLinkFromStyle(this, nodeAttributes.style);

			if (richLink) {
				section.lines.push(`<div><a href="${htmlentities(richLink.href)}">${htmlentities(richLink.title || richLink.href)}</a></div>`);
				skipDepth = 1;
			} else if (tagName === 'div' && cssValue(this, nodeAttributes.style, '--en-task-group') === 'true') {
				const groupId = cssValue(this, nodeAttributes.style, '--en-id');
				const items = tasks.filter(t => t.groupId === groupId).map(t => {
					const checkedHtml = t.completed ? ' checked="checked" ' : ' ';
					return `<li><input${checkedHtml}type="checkbox" onclick="return false;" />${htmlentities(t.title + taskDetails(t))}</li>`;
				});
				if (items.length) section.lines.push(`<ul>${items.join('')}</ul>`);
				skipDepth = 1;
			} else if (tagName === 'en-crypt') {
				if (stats) stats.encryptedBlocks++;
				enCrypt = { attributes: nodeAttributes, data: '' };
			} else if (tagName === 'en-media') {
				const nodeAttributes = attributeToLowerCase(node);
				const hash = nodeAttributes.hash;

				const resource = resolveEnMedia(hash);

				// If the resource does not appear among the note's resources, it
				// means it's an attachment. It will be appended along with the
				// other remaining resources at the bottom of the markdown text.
				if (resource && !!resource.id) {
					section.lines = addResourceTag(section.lines, resource, withoutEvernoteAttributes(nodeAttributes));
				} else if (stats) {
					stats.missingResources++;
				}
			} else if (tagName === 'en-todo') {
				const checkedHtml = nodeAttributes.checked && nodeAttributes.checked.toLowerCase() === 'true' ? ' checked="checked" ' : ' ';
				section.lines.push(`<input${checkedHtml}type="checkbox" onclick="return false;" />`);
			} else if (tagName === 'li' && cssValue(this, nodeAttributes.style, '--en-checked')) {
				const checkedHtml = cssValue(this, nodeAttributes.style, '--en-checked') === 'true' ? ' checked="checked" ' : ' ';
				section.lines.push(`<${tagName}${attributesStr}> <input${checkedHtml}type="checkbox" onclick="return false;" />`);
			} else if (htmlUtils.isSelfClosingTag(tagName)) {
				section.lines.push(`<${tagName}${attributesStr}/>`);
			} else {
				section.lines.push(`<${tagName}${attributesStr}>`);
			}
		});

		saxStream.on('closetag', (node: string) => {
			if (skipDepth) {
				skipDepth--;
				return;
			}
			const tagName = node ? node.toLowerCase() : node;
			if (tagName === 'en-crypt') {
				section.lines.push(`<pre class="evernote-encrypted">${htmlentities(enCryptToText(enCrypt))}</pre>`);
				enCrypt = null;
				return;
			}
			if (!htmlUtils.isSelfClosingTag(tagName) && tagName !== 'en-media' && tagName !== 'en-todo') section.lines.push(`</${tagName}>`);
		});

		saxStream.on('attribute', () => {});

		saxStream.on('end', () => {
			const attachmentLines: string[] = [];
			for (const r of remainingResources) {
				attachmentLines.push('<div>');
				addResourceTag(attachmentLines, r, {});
				attachmentLines.push('</div>');
			}
			const noteEndIndex = section.lines.lastIndexOf('</en-note>');
			section.lines.splice(noteEndIndex >= 0 ? noteEndIndex : section.lines.length, 0, ...attachmentLines);

			resolve({
				content: section,
				resources: remainingResources,
			});
		});

		stream.pipe(saxStream);
	});
};

// eslint-disable-next-line import/prefer-default-export -- file is named after its functional area, default-export of `enexXmlToHtml` would diverge from the file name
export const enexXmlToHtml = async (xmlString: string, resources: ResourceEntity[], tasks: ExtractedTask[], stats: EnexConversionStats = null): Promise<string> => {
	const stream = stringToStream(xmlString);
	const result = await enexXmlToHtml_(stream, resources, tasks, stats);

	const preCleaning = result.content.lines.join('');
	const final = await beautifyHtml(preCleaning);
	return final.join('');
};

const beautifyHtml = (html: string): Promise<string[]> => {
	// The clean-html package doesn't appear to be robust enough to deal with the crazy HTML that Evernote can generate.
	// In the best case scenario it will throw an error but in some cases it will go into an infinite loop, so
	// for that reason we need to disable it.
	//
	// Fixed https://github.com/laurent22/joplin/issues/3958

	return Promise.resolve([html]);

	// return new Promise((resolve) => {
	// 	try {
	// 		cleanHtml.clean(html, { wrap: 0 }, (...cleanedHtml) => resolve(cleanedHtml));
	// 	} catch (error) {
	// 		console.warn(`Could not clean HTML - the "unclean" version will be used: ${error.message}: ${html.trim().substr(0, 512).replace(/[\n\r]/g, ' ')}...`);
	// 		resolve([html]);
	// 	}
	// });
};

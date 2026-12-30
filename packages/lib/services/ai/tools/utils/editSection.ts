import { ToolError } from '../types';
import { isSectionPath, normalizeHeading, noteSections, OutlineSection, resolveSection, sectionLabel, sectionsMatching, uniqueAddress } from './noteOutline';

export interface SectionEdit {
	section: string;
	expected_heading?: string;
	mode: 'append' | 'replace';
	text: string;
}

const sameHeading = (a: string, b: string) => normalizeHeading(a).toLowerCase() === normalizeHeading(b).toLowerCase();

// The text must not run onto a heading line that has no trailing newline, and
// a following heading needs a blank line before it, or a setext heading would
// absorb the last line of text.
const splice = (body: string, from: number, to: number, text: string) => {
	let middle = text;
	if (middle && from > 0 && body[from - 1] !== '\n') middle = `\n${middle}`;
	if (middle && to < body.length && !/\n\s*\n$/.test(middle)) middle = middle.replace(/\n?$/, '\n\n');
	return `${body.slice(0, from)}${middle}${body.slice(to)}`;
};

// Pairs each heading with the start of its parent heading, or -1 at the top
// level, using the same nesting rule as the outline paths.
const withParentStarts = (sections: OutlineSection[]) => {
	const stack: OutlineSection[] = [];
	return sections.filter(s => s.path !== '0').map(section => {
		while (stack.length && stack[stack.length - 1].level >= section.level) stack.pop();
		const parentStart = stack.length ? stack[stack.length - 1].start : -1;
		stack.push(section);
		return { section, parentStart };
	});
};

// The headings after the edited text must come through unchanged, under the
// same parent: an unclosed code fence would turn them into code, and a heading
// shallower than the next one would become its parent, even if it has the same
// name as the old parent. Headings before the text cannot be affected.
const applyEdit = (body: string, sections: OutlineSection[], from: number, to: number, text: string) => {
	const newBody = splice(body, from, to, text);
	const delta = newBody.length - body.length;
	const following = withParentStarts(sections).filter(h => h.section.start >= to);
	const newFollowing = withParentStarts(noteSections(newBody)).filter(h => h.section.start >= to + delta);

	if (newFollowing.length !== following.length) {
		throw new ToolError('"section_edit.text" would change how the rest of the note is parsed, for example by leaving a code fence or HTML comment open.');
	}
	const moved = following.find(({ section, parentStart }, i) => {
		const updated = newFollowing[i];
		const expectedParentStart = parentStart >= to ? parentStart + delta : parentStart;
		return updated.section.level !== section.level || updated.section.heading !== section.heading || updated.parentStart !== expectedParentStart;
	});
	if (moved) {
		throw new ToolError(`"section_edit.text" contains a heading that would take over "${moved.section.heading}". To add a new section, use replace_text on the heading it should go before.`);
	}
	return newBody;
};

const editSection = (body: string, edit: SectionEdit) => {
	if (typeof edit.section !== 'string' || !edit.section.trim()) throw new ToolError('"section_edit.section" is required');
	if (edit.mode !== 'append' && edit.mode !== 'replace') throw new ToolError('"section_edit.mode" must be "append" or "replace"');
	if (typeof edit.text !== 'string') throw new ToolError('"section_edit.text" is required');

	const sections = noteSections(body);
	const resolution = resolveSection(body, edit.section, sections);
	if (!resolution.section) throw new ToolError(resolution.error);
	const section = resolution.section;

	// A path points at whatever heading is there now, which may not be the one
	// the model read if headings were added or removed above it since. The
	// expected heading must also be unique, or a shifted path could land on
	// another section with the same heading and still pass the check.
	if (section.path !== '0') {
		if (isSectionPath(edit.section) && typeof edit.expected_heading !== 'string') {
			throw new ToolError('"section_edit.expected_heading" is required when "section" is a path. Pass the heading returned by read_note, or address the section by its heading text instead.');
		}
		if (typeof edit.expected_heading === 'string') {
			const matching = sectionsMatching(sections, edit.expected_heading);
			if (!matching.includes(section)) {
				throw new ToolError(`Section ${section.path} is now "${sectionLabel(sections, section)}", not "${edit.expected_heading}". The note has changed since it was read; call read_note with outline: true to get the current paths.`);
			}
			if (matching.length > 1) {
				if (!uniqueAddress(sections, section)) {
					throw new ToolError(`Several sections have the exact headings "${sectionLabel(sections, section)}", so section_edit cannot tell them apart. Use replace_text instead.`);
				}
				// All matches are listed, not just the one at the path, since that
				// path may be the stale one.
				const candidates = matching.map(s => `"${sectionLabel(sections, s)}" (${s.path})`).join(', ');
				throw new ToolError(`"${edit.expected_heading}" matches several headings, so it cannot confirm the section. Pass the one you mean as expected_heading, or address the section by it: ${candidates}`);
			}
		}
	}

	if (edit.mode === 'replace') {
		const firstHeading = noteSections(edit.text).find(s => s.path !== '0');
		if (section.path !== '0' && firstHeading && !edit.text.slice(0, firstHeading.start).trim() && sameHeading(firstHeading.heading, section.heading)) {
			throw new ToolError(`"section_edit.text" starts with the "${section.heading}" heading, which is kept. Pass only the content under the heading.`);
		}
		return applyEdit(body, sections, section.headingEnd, section.end, edit.text);
	}

	const text = edit.text.replace(/\s+$/, '');
	if (!text) throw new ToolError('"section_edit.text" must not be empty when appending');

	// Appending after the last line of text, rather than after the blank lines
	// that separate it from the next heading, lets a list continue unbroken.
	const own = body.slice(section.headingEnd, section.subsectionsStart);
	const lastText = own.replace(/\s+$/, '');
	const trailing = own.slice(lastText.length);
	const newOwn = lastText ? `${lastText}\n${text}${trailing}` : `${text}${trailing}`;
	return applyEdit(body, sections, section.headingEnd, section.subsectionsStart, newOwn);
};

export default editSection;

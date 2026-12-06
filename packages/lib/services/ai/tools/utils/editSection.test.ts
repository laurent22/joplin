import editSection, { SectionEdit } from './editSection';

describe('editSection', () => {

	test.each<[string, string, SectionEdit, string]>([
		[
			'should continue a list when appending',
			'# Tasks\n\n- a\n- b\n\n# Done\n\n- c\n',
			{ section: 'Tasks', mode: 'append', text: '- new\n' },
			'# Tasks\n\n- a\n- b\n- new\n\n# Done\n\n- c\n',
		],
		[
			'should append before subsections',
			'# Release\n\nintro\n\n## Desktop\n\nd\n',
			{ section: '1', expected_heading: 'Release', mode: 'append', text: 'more' },
			'# Release\n\nintro\nmore\n\n## Desktop\n\nd\n',
		],
		[
			'should start a new paragraph when the appended text starts with an empty line',
			'# A\n\npara',
			{ section: 'A', mode: 'append', text: '\nnew para' },
			'# A\n\npara\n\nnew para',
		],
		[
			'should keep a following setext heading intact',
			'# A\nB\n---\n',
			{ section: 'A', mode: 'append', text: 'text' },
			'# A\ntext\n\nB\n---\n',
		],
		[
			'should not run onto a heading with no trailing newline',
			'intro\n\n# A',
			{ section: 'A', mode: 'append', text: 'x' },
			'intro\n\n# A\nx',
		],
		[
			'should append to an empty preamble',
			'# A\n\ntext\n',
			{ section: '0', mode: 'append', text: 'pre' },
			'pre\n\n# A\n\ntext\n',
		],
		[
			'should replace subsections but keep the heading',
			'# One\n\nold\n\n## Sub\n\nx\n\n# Two\n\ny\n',
			{ section: '1', expected_heading: 'One', mode: 'replace', text: '\nnew' },
			'# One\n\nnew\n\n# Two\n\ny\n',
		],
		[
			'should keep both lines of a setext heading',
			'Title\n=====\n\nold\n',
			{ section: 'Title', mode: 'replace', text: '\nnew\n' },
			'Title\n=====\n\nnew\n',
		],
		[
			'should replace the preamble',
			'old intro\n\n# A\n',
			{ section: '0', mode: 'replace', text: 'new intro' },
			'new intro\n\n# A\n',
		],
		[
			'should clear a section replaced with empty text',
			'# A\n\nold\n\n# B\n',
			{ section: 'A', mode: 'replace', text: '' },
			'# A\n# B\n',
		],
		[
			'should allow appending a heading at the level of the subsections',
			'# A\n\nintro\n\n## Old\n\nx\n',
			{ section: 'A', mode: 'append', text: '\n## New' },
			'# A\n\nintro\n\n## New\n\n## Old\n\nx\n',
		],
		[
			'should accept a closed code fence containing a heading-like line',
			'# A\n\nold\n\n# B\n',
			{ section: 'A', mode: 'replace', text: '```\n# not a heading\n```' },
			'# A\n```\n# not a heading\n```\n\n# B\n',
		],
		[
			'should accept a parent-prefixed expected heading',
			'# A\n\n## List\n\n- x\n\n# B\n\n## List\n\n- y\n',
			{ section: '2.1', expected_heading: 'b > list', mode: 'append', text: '- z' },
			'# A\n\n## List\n\n- x\n\n# B\n\n## List\n\n- y\n- z\n',
		],
	])('%s', (_name, body, edit, expected) => {
		expect(editSection(body, edit)).toBe(expected);
	});

	test.each<[SectionEdit, RegExp]>([
		[{ section: '2', mode: 'append', text: 'x' }, /"section_edit.expected_heading" is required/],
		[{ section: '2', expected_heading: 'A', mode: 'append', text: 'x' }, /Section 2 is now "B", not "A"/],
		[{ section: 'B', mode: 'replace', text: '# B\n\nnew' }, /starts with the "B" heading/],
		[{ section: 'Nope', mode: 'append', text: 'x' }, /No section matches "Nope"/],
		[{ section: 'A', mode: 'append', text: ' \n' }, /must not be empty/],
		[{ section: '2.1', expected_heading: 'List', mode: 'append', text: 'x' }, /"B > List" \(2\.1\), "C > List" \(3\.1\)/],
		// The path has shifted onto another "List", which a bare heading would not catch.
		[{ section: '3.1', expected_heading: 'B > List', mode: 'append', text: 'x' }, /Section 3.1 is now "C > List", not "B > List"/],
		[{ section: 'B', mode: 'append', text: '# New\n\nx' }, /would take over "List"/],
		[{ section: 'D', mode: 'append', text: '## New' }, /would take over "Deep"/],
		// Same name as the old parent, so only the parent's position tells them apart.
		[{ section: 'B', mode: 'append', text: '# B' }, /would take over "List"/],
		[{ section: 'A', mode: 'replace', text: '<!--\nhidden' }, /leaving a code fence or HTML comment open/],
		[{ section: 'A', mode: 'replace', text: '```\ncode' }, /leaving a code fence or HTML comment open/],
		[{ section: 'C', mode: 'append', text: '```js\nx' }, /leaving a code fence or HTML comment open/],
		[{ section: '5.1', expected_heading: 'E > Day', mode: 'append', text: 'x' }, /cannot tell them apart/],
	])('should reject invalid edit %#', (edit, expectedError) => {
		const body = '# A\n\na\n\n# B\n\nb\n\n## List\n\n- x\n\n# C\n\n## List\n\n- y\n\n# D\n\n### Deep\n\n- z\n\n# E\n\n## Day\n\n# E\n\n## Day\n';
		expect(() => editSection(body, edit)).toThrow(expectedError);
	});

});

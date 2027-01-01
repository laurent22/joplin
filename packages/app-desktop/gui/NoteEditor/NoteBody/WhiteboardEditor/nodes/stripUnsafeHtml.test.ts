import stripUnsafeHtml from './stripUnsafeHtml';

describe('stripUnsafeHtml', () => {

	test.each([
		[
			'remove a style element',
			'<p>Hello</p><style>.rli-sideBar { outline: 3px solid magenta; }</style>',
			'<p>Hello</p>',
		],
		[
			'remove a style element containing a remote @import',
			'<style>@import url(http://evil.example/beacon.css);</style><p>Hi</p>',
			'<p>Hi</p>',
		],
		[
			'remove multiple style elements',
			'<style>a{}</style><p>x</p><style>b{}</style>',
			'<p>x</p>',
		],
		[
			'remove an uppercase STYLE element',
			'<P>x</P><STYLE>@import url(http://evil.example/x.css);</STYLE>',
			'<p>x</p>',
		],
		[
			'remove a mixed-case Style element',
			'<Style>a{}</Style><p>y</p>',
			'<p>y</p>',
		],
		[
			'keep rich card content (images, formatting, links)',
			'<p><strong>Bold</strong> <a href="https://example.com">link</a> <img src="x.png"></p>',
			'<p><strong>Bold</strong> <a href="https://example.com">link</a> <img src="x.png"></p>',
		],
		[
			'keep inline style attributes, which cannot reach the app chrome',
			'<p style="color: red">text</p>',
			'<p style="color: red">text</p>',
		],
		[
			'remove a frame that loads a local page',
			'<p>x</p><iframe src="services/plugins/UserWebviewIndex.html"></iframe><iframe src="file:///tmp/a.html"></iframe>',
			'<p>x</p>',
		],
		[
			'remove a frame with inline content',
			'<p>x</p><iframe src="https://example.com" srcdoc="<p>y</p>"></iframe>',
			'<p>x</p>',
		],
		[
			'remove an object that is not a PDF file',
			'<p>x</p><object data="file:///tmp/a.html#.pdf" type="application/pdf"></object><object data="file:///tmp/a.pdf" type="text/html"></object>',
			'<p>x</p>',
		],
		[
			'remove a frame hidden in a noscript element',
			'<p>x</p><noscript><p title="</noscript><iframe src=file:///tmp/a.html></iframe>"></p></noscript>',
			'<p>x</p>',
		],
		[
			'keep video and PDF embeds',
			'<iframe src="https://www.youtube-nocookie.com/embed/abc"></iframe><object data="file:///tmp/a.pdf#page=2" type="application/pdf"></object>',
			'<iframe src="https://www.youtube-nocookie.com/embed/abc"></iframe><object data="file:///tmp/a.pdf#page=2" type="application/pdf"></object>',
		],
		[
			'keep checkboxes',
			'<input type="checkbox" checked="">',
			'<input type="checkbox" checked="">',
		],
	])('should %s', (_label, input, expected) => {
		expect(stripUnsafeHtml(input)).toBe(expected);
	});

	test('should return empty input unchanged', () => {
		expect(stripUnsafeHtml('')).toBe('');
	});
});

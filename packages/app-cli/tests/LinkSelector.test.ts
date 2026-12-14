import LinkSelector from '../app/LinkSelector';

describe('LinkSelector', () => {
	it('should find single-line links with exact coordinates', () => {
		const selector = new LinkSelector();
		const text = [
			'First line without links',
			'See http://127.0.0.1:9167/0 and http://127.0.0.1:9167/1',
			'Last line',
		].join('\n');

		expect(selector.findLinks(text)).toEqual([
			{ link: 'http://127.0.0.1:9167/0', noteX: 4, noteY: 1 },
			{ link: 'http://127.0.0.1:9167/1', noteX: 32, noteY: 1 },
		]);
	});

	it('should find attachment URLs split across wrapped lines', () => {
		const selector = new LinkSelector();
		const text = [
			'![very long alt text that pushes the url to the edge](http://127.0.0.1:916',
			'7/42)',
			'![another image](http://127.0.0.1:',
			'9167/108)',
		].join('\n');

		expect(selector.findLinks(text)).toEqual([
			{ link: 'http://127.0.0.1:9167/42', noteX: 54, noteY: 0 },
			{ link: 'http://127.0.0.1:9167/108', noteX: 17, noteY: 2 },
		]);
	});

	it('should find attachment URLs wrapped across more than two lines', () => {
		const selector = new LinkSelector();
		const text = [
			'prefix http://127.',
			'0.0.1:916',
			'7/999 suffix',
		].join('\n');

		expect(selector.findLinks(text)).toEqual([
			{ link: 'http://127.0.0.1:9167/999', noteX: 7, noteY: 0 },
		]);
	});

	it('should navigate wrapped links with changeLink()', () => {
		const selector = new LinkSelector();
		const widget = {
			noteId: 'note-1',
			scrollTop_: 0,
			innerHeight: 20,
			renderedText_: [
				'![long alt](http://127.0.0.1:916',
				'7/1)',
				'![second](http://127.0.0.1:9167/2)',
			].join('\n'),
			pageUp: () => {},
			pageDown: () => {},
		};

		selector.changeLink(widget, 1);
		expect(selector.link).toBe('http://127.0.0.1:9167/1');
		expect(selector.noteX).toBe(12);
		expect(selector.noteY).toBe(0);

		selector.changeLink(widget, 1);
		expect(selector.link).toBe('http://127.0.0.1:9167/2');
		expect(selector.noteX).toBe(10);
		expect(selector.noteY).toBe(2);

		selector.changeLink(widget, -1);
		expect(selector.link).toBe('http://127.0.0.1:9167/1');
	});
});

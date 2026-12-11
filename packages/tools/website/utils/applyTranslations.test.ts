// cspell:ignore Autorska prava Pravila privatnosti
import applyTranslations from './applyTranslations';

describe('applyTranslations', () => {

	it('should apply translations', async () => {
		const tests = [
			{
				html: '<div><span translate>Translate me</span></div>',
				translations: {
					'Translate me': ['Traduis moi'],
				},
				htmlTranslated: '<div>\n<span translate="">\nTraduis moi\n</span>\n</div>',
			},
			{
				html: '<div><span translate>Missing translation</span></div>',
				translations: {},
				htmlTranslated: '<div>\n<span translate="">\nMissing translation\n</span>\n</div>',
			},
			{
				html: '<h1 translate class="text-center">\nFree your <span class="frame-bg frame-bg-blue">notes</span>\n</h1>',
				translations: {
					'Free your <span class="frame-bg frame-bg-blue">notes</span>': ['Libérez vos <span class="frame-bg frame-bg-blue">notes</span>'],
				},
				htmlTranslated: '<h1 translate="" class="text-center">\nLibérez vos <span class="frame-bg frame-bg-blue">notes</span>\n</h1>',
			},
			{
				html: '<div translate>Save <span class="frame-bg frame-bg-blue">web pages</span> <br />as notes</div>',
				translations: {
					'Save <span class="frame-bg frame-bg-blue">web pages</span> <br>as notes': ['Sauvegardez vos <span class="frame-bg frame-bg-blue">pages web</span> <br>en notes'],
				},
				htmlTranslated: '<div translate="">\nSauvegardez vos <span class="frame-bg frame-bg-blue">pages web</span> <br>en notes\n</div>',
			},
		];

		for (const test of tests) {
			const actual = applyTranslations(test.html, 'fr_FR', test.translations);
			expect(actual).toEqual(test.htmlTranslated);
		}
	});

	it('should fall back to English for empty translations', () => {
		const html = '<span translate>Plugins</span>';
		const translations = {
			'Plugins': [''],
		};

		const actual = applyTranslations(html, 'hr_HR', translations);

		expect(actual).toEqual('<span translate="">\nPlugins\n</span>');
	});

	it('should fall back to English for whitespace-only translations', () => {
		const html = '<span translate>News</span>';
		const translations = {
			'News': ['   '],
		};

		const actual = applyTranslations(html, 'hr_HR', translations);

		expect(actual).toEqual('<span translate="">\nNews\n</span>');
	});

	it('should translate copyright text and preserve the year placeholder', () => {
		const html = '<span translate>Copyright &copy; 2016-{{yyyy}} Laurent Cozic</span>';
		const translations = {
			'Copyright © 2016-{{yyyy}} Laurent Cozic': ['Autorska prava © 2016.-{{yyyy}}. Laurent Cozic'],
		};

		const actual = applyTranslations(html, 'hr_HR', translations);

		expect(actual).toEqual('<span translate="">\nAutorska prava © 2016.-{{yyyy}}. Laurent Cozic\n</span>');
	});

	it('should preserve link attributes when translating navigation text', () => {
		const html = '<a translate href="/privacy/" class="fw500">Privacy Policy</a>';
		const translations = {
			'Privacy Policy': ['Pravila privatnosti'],
		};

		const actual = applyTranslations(html, 'hr_HR', translations);

		expect(actual).toEqual('<a translate="" href="/privacy/" class="fw500">\nPravila privatnosti\n</a>');
	});

});

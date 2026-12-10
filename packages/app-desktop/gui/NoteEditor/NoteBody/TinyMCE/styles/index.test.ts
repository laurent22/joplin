import styles from './index';
import { ThemeAppearance } from '@joplin/lib/themes/type';
import { NoteBodyEditorProps } from '../../../utils/types';

jest.mock('@joplin/lib/theme', () => ({
	buildStyle: (_key: unknown, _themeId: unknown, callback: (theme: unknown)=> unknown) => callback({
		appearance: ThemeAppearance.Light,
		backgroundColor: '#ffffff',
		backgroundColor3: '#f4f5f6',
		color3: '#333333',
		mainPadding: 10,
		toolbarHeight: 24,
		toolbarIconSize: 16,
		toolbarPadding: 4,
	}),
}));

describe('TinyMCE/styles/index', () => {
	test('should render extra toolbar containers above disabledOverlay so editor toggle remains clickable', () => {
		const result = styles({
			style: { width: 800, height: 600 },
			themeId: 1,
			watchedNoteFiles: [],
		} as unknown as NoteBodyEditorProps);

		expect(result.rightExtraToolbarContainer.zIndex).toBeGreaterThan(result.disabledOverlay.zIndex);
		expect(result.leftExtraToolbarContainer.zIndex).toBeGreaterThan(result.disabledOverlay.zIndex);
	});
});

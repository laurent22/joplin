import { ElectronApplication } from '@playwright/test';
import { expect } from './test';
import type { Menu } from 'electron';

type GlobalWithMenu = typeof globalThis & { lastPopupMenu?: Menu|null };

// Native context menus can't be controlled from Playwright.
const mockContextMenu = async (electronApp: ElectronApplication) => {
	await electronApp.evaluate(({ Menu }) => {
		Menu.prototype.popup = function(this: Menu) {
			(globalThis as GlobalWithMenu).lastPopupMenu = this;
		};
	});

	return {
		clickItem: async (id: string) => {
			await expect.poll(() => electronApp.evaluate((_electron, id) => {
				const global = globalThis as GlobalWithMenu;
				const item = global.lastPopupMenu?.getMenuItemById(id);
				if (!item) return false;

				global.lastPopupMenu = null;
				item.click();
				return true;
			}, id)).toBe(true);
		},
	};
};

export default mockContextMenu;

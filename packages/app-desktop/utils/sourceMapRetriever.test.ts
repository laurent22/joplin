import { mkdir, remove, writeFile } from 'fs-extra';
import { createTempDir } from '@joplin/lib/testing/test-utils';
import { join } from 'path';
import retrieveSourceMap from './sourceMapRetriever';

const testMap = '{"version":3,"sources":["original.ts"],"names":[],"mappings":"AAAA"}';

interface TestCase {
	description: string;
	files: Record<string, string>;
	directories: string[];
	source: string;
	expectedMap: string | null;
}

describe('sourceMapRetriever', () => {
	test.each<TestCase>([
		{
			description: 'returns the map without reading the generated file',
			files: { 'bundle.js.map': testMap },
			directories: [],
			source: 'bundle.js',
			expectedMap: testMap,
		},
		{
			description: 'returns the map when the generated file also exists',
			files: { 'bundle.js': '"use strict";(()=>{})();', 'bundle.js.map': testMap },
			directories: [],
			source: 'bundle.js',
			expectedMap: testMap,
		},
		{
			description: 'returns null when there is no .map sibling',
			files: { 'bundle.js': '"use strict";(()=>{})();' },
			directories: [],
			source: 'bundle.js',
			expectedMap: null,
		},
		{
			description: 'returns null when the .map path is a directory',
			files: { 'bundle.js': '"use strict";(()=>{})();' },
			directories: ['bundle.js.map'],
			source: 'bundle.js',
			expectedMap: null,
		},
		{
			description: 'resolves a .map sibling for a file:// URL source',
			files: { 'bundle.js.map': testMap },
			directories: [],
			source: 'file://BUNDLE_PATH',
			expectedMap: testMap,
		},
	])('$description', async ({ files, directories, source, expectedMap }) => {
		const tempDir = await createTempDir();
		try {
			for (const [name, content] of Object.entries(files)) {
				await writeFile(join(tempDir, name), content);
			}
			for (const name of directories) {
				await mkdir(join(tempDir, name));
			}
			const sourcePath = source.replace('BUNDLE_PATH', join(tempDir, 'bundle.js'));
			const result = retrieveSourceMap(sourcePath);
			if (expectedMap === null) {
				expect(result).toBeNull();
			} else {
				expect(result?.map).toBe(expectedMap);
				expect(result?.url).toBe(join(tempDir, 'bundle.js.map'));
			}
		} finally {
			await remove(tempDir);
		}
	});
});

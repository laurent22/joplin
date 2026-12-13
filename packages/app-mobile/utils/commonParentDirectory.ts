// Returns the deepest directory that contains both paths. Paths must be absolute.
const commonParentDirectory = (path1: string, path2: string) => {
	const parts1 = path1.split('/').filter(p => !!p);
	const parts2 = path2.split('/').filter(p => !!p);

	const commonParts: string[] = [];
	for (let i = 0; i < Math.min(parts1.length, parts2.length); i++) {
		if (parts1[i] !== parts2[i]) break;
		commonParts.push(parts1[i]);
	}

	return `/${commonParts.join('/')}`;
};

export default commonParentDirectory;

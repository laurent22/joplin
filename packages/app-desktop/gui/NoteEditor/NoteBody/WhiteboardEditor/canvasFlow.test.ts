import { canvasToFlow } from './canvasFlow';

test('group fills render behind connections between text cards', () => {
	const { nodes, edges } = canvasToFlow({
		nodes: [
			{ id: 'group', type: 'group', x: 0, y: 0, width: 600, height: 200, color: '1' },
			{ id: 'a', type: 'text', x: 20, y: 20, width: 200, height: 140, text: 'A' },
			{ id: 'b', type: 'text', x: 380, y: 20, width: 200, height: 140, text: 'B' },
		],
		edges: [{ id: 'connection', fromNode: 'a', toNode: 'b' }],
	});

	const connectionZ = edges[0].zIndex ?? 0;
	expect(nodes[0].zIndex ?? 0).toBeLessThan(connectionZ);
	expect(nodes[1].zIndex ?? 0).toBeGreaterThanOrEqual(connectionZ);
});

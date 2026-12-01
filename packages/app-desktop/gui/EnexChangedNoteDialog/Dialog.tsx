import * as React from 'react';
import { Dispatch } from 'redux';
import { useCallback, useMemo, useState } from 'react';
import { _ } from '@joplin/lib/locale';
import DialogButtonRow, { ClickEvent } from '../DialogButtonRow';
import Dialog from '@joplin/lib/components/Dialog';
import DialogTitle from '../DialogTitle';
import { ChangedNoteAction } from '@joplin/lib/import-enex-reimport';
import { lineDiff } from '@joplin/lib/services/conflict/lineDiff';

export interface EnexChangedNoteChoice {
	action: ChangedNoteAction;
	applyToAll: boolean;
}

interface Props {
	themeId: number;
	dispatch: Dispatch;
	title: string;
	joplinBody: string;
	importedBody: string;
	onClose: (result: EnexChangedNoteChoice)=> void;
}

export default function(props: Props) {
	const [applyToAll, setApplyToAll] = useState(false);
	const { onClose, joplinBody, importedBody } = props;

	const parts = useMemo(() => lineDiff(joplinBody, importedBody), [joplinBody, importedBody]);

	const onCancel = useCallback(() => {
		onClose({ action: 'keep', applyToAll: false });
	}, [onClose]);

	const onButtonRowClick = useCallback((event: ClickEvent) => {
		const action = event.buttonName === 'ok' ? 'keep' : event.buttonName as ChangedNoteAction;
		onClose({ action, applyToAll });
	}, [onClose, applyToAll]);

	const renderDiff = () => {
		if (!parts) return <p>{_('The notes are too large to compare.')}</p>;
		return (
			<pre className="diff">
				{parts.flatMap((part, partIndex) => part.text.replace(/\n$/, '').split('\n').map((line, lineIndex) => (
					<div key={`${partIndex}-${lineIndex}`} className={part.type}>{line}</div>
				)))}
			</pre>
		);
	};

	// The OK button is the default for Enter, so it is the safe choice.
	return (
		<Dialog onCancel={onCancel} className="enex-changed-note-dialog">
			<div className="dialog-root">
				<DialogTitle title={_('Note changed since the earlier import')}/>
				<div className="dialog-content">
					<p className="note-title">{props.title}</p>
					{renderDiff()}
					<label className="option">
						<input
							type="checkbox"
							checked={applyToAll}
							onChange={event => setApplyToAll(event.target.checked)}
						/>
						{_('Do the same for all remaining notes')}
					</label>
				</div>
				<DialogButtonRow
					themeId={props.themeId}
					onClick={onButtonRowClick}
					okButtonLabel={_('Keep Joplin version')}
					cancelButtonShow={false}
					customButtons={[
						{ name: 'overwrite', label: _('Use re-imported version') },
						{ name: 'both', label: _('Keep both') },
					]}
				/>
			</div>
		</Dialog>
	);
}

import * as React from 'react';
import { Dispatch } from 'redux';
import { useCallback, useState } from 'react';
import { _ } from '@joplin/lib/locale';
import DialogButtonRow, { ClickEvent } from '../DialogButtonRow';
import Dialog from '@joplin/lib/components/Dialog';
import DialogTitle from '../DialogTitle';

export interface EnexImportChoice {
	webClipsAsHtml: boolean;
	keepColors: boolean;
	updateEarlierImport: boolean;
}

interface Props {
	themeId: number;
	dispatch: Dispatch;
	isMarkdownImport: boolean;
	webClipsAsHtml: boolean;
	keepColors: boolean;
	updateEarlierImport?: boolean;
	onClose: (choice: EnexImportChoice|null)=> void;
}

export default function(props: Props) {
	const [webClipsAsHtml, setWebClipsAsHtml] = useState(props.webClipsAsHtml);
	const [keepColors, setKeepColors] = useState(props.keepColors);
	const [updateEarlierImport, setUpdateEarlierImport] = useState(!!props.updateEarlierImport);

	const { onClose } = props;

	const onCancel = useCallback(() => {
		onClose(null);
	}, [onClose]);

	const onButtonRowClick = useCallback((event: ClickEvent) => {
		if (event.buttonName === 'ok') {
			onClose({ webClipsAsHtml, keepColors, updateEarlierImport });
		} else {
			onClose(null);
		}
	}, [onClose, webClipsAsHtml, keepColors, updateEarlierImport]);

	const renderWebClips = () => {
		return (
			<div className="web-clips">
				<p>{_('Full-page and article web clips lose their layout when they are converted to Markdown. Imported as HTML notes, they keep it, and you can still convert them to Markdown later.\n\nHow do you want to import web clips?')}</p>
				<label className="option">
					<input
						type="radio"
						name="enex-web-clips"
						checked={!webClipsAsHtml}
						onChange={() => setWebClipsAsHtml(false)}
					/>
					{_('Convert to Markdown')}
				</label>
				<label className="option">
					<input
						type="radio"
						name="enex-web-clips"
						checked={webClipsAsHtml}
						onChange={() => setWebClipsAsHtml(true)}
					/>
					{_('Import as HTML')}
				</label>
			</div>
		);
	};

	const renderColors = () => {
		return <>
			<label className="option">
				<input
					type="checkbox"
					checked={keepColors}
					onChange={event => setKeepColors(event.target.checked)}
				/>
				{_('Keep text colours')}
			</label>
			<p className="hint">{_('Markdown has no colours, so coloured text is wrapped in HTML tags, which makes the notes harder to edit.')}</p>
		</>;
	};

	return (
		<Dialog onCancel={onCancel} className="enex-import-dialog">
			<div className="dialog-root">
				<DialogTitle title={_('Evernote import')}/>
				<div className="dialog-content">
					{props.isMarkdownImport && renderWebClips()}
					{props.isMarkdownImport && renderColors()}
					<label className="option">
						<input
							type="checkbox"
							checked={updateEarlierImport}
							onChange={event => setUpdateEarlierImport(event.target.checked)}
						/>
						{_('Update notes from an earlier import')}
					</label>
					<p className="hint">{_('Notes imported before from the same files are updated instead of imported again. Notes you changed since then are shown to you first.')}</p>
				</div>
				<DialogButtonRow
					themeId={props.themeId}
					onClick={onButtonRowClick}
					okButtonLabel={_('Import')}
				/>
			</div>
		</Dialog>
	);
}

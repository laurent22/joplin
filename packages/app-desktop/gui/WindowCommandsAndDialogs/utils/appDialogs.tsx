import * as React from 'react';
import { Dispatch } from 'redux';

import SyncWizardDialog from '../../SyncWizard/Dialog';
import MasterPasswordDialog from '../../MasterPasswordDialog/Dialog';
import NoteLockUnlockDialog from '../../NoteLockUnlockDialog/Dialog';
import NoteLockMigrationDialog from '../../NoteLockMigrationDialog/Dialog';
import EditFolderDialog from '../../EditFolderDialog/Dialog';
import EnexChangedNoteDialog from '../../EnexChangedNoteDialog/Dialog';
import EnexImportDialog from '../../EnexImportDialog/Dialog';
import PdfViewer from '../../PdfViewer';

interface RegisteredDialogProps {
	themeId: number;
	key: string;
	dispatch: Dispatch;
}

interface RegisteredDialog {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Each dialog requires different customProps; the render functions intentionally spread an open shape
	render: (props: RegisteredDialogProps, customProps: any)=> React.ReactNode;
}

const appDialogs: Record<string, RegisteredDialog> = {
	syncWizard: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <SyncWizardDialog key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},

	masterPassword: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <MasterPasswordDialog key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},

	noteLockUnlock: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <NoteLockUnlockDialog key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},

	noteLockMigration: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <NoteLockMigrationDialog key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},

	editFolder: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <EditFolderDialog key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},
	enexChangedNote: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <EnexChangedNoteDialog key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},
	enexImport: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <EnexImportDialog key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},
	pdfViewer: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See RegisteredDialog.render
		render: (props: RegisteredDialogProps, customProps: any) => {
			return <PdfViewer key={props.key} dispatch={props.dispatch} themeId={props.themeId} {...customProps}/>;
		},
	},
};

export default appDialogs;

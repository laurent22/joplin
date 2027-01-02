import * as React from 'react';

import { Component } from 'react';

import { connect } from 'react-redux';
import { Dispatch } from 'redux';
import { FlatList, Text, StyleSheet, Button, View } from 'react-native';
import { FolderEntity, NoteEntity } from '@joplin/lib/services/database/types';
import { AppState } from '../utils/types';
import getEmptyFolderMessage from '@joplin/lib/components/shared/NoteList/getEmptyFolderMessage';
import Folder from '@joplin/lib/models/Folder';

import { _ } from '@joplin/lib/locale';
import NoteItem from './NoteItem';
import { themeStyle } from './global-style';

interface NoteListProps {
	themeId: number;
	dispatch: Dispatch;
	notesSource: string;
	noteTypeFilter: string;
	items: NoteEntity[];
	folders: FolderEntity[];
	noteSelectionEnabled?: boolean;
	selectedFolderId: string|null;
}

class NoteListComponent extends Component<NoteListProps> {
	private rootRef_: FlatList;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- StyleSheet.NamedStyles<T> requires T to be the style record being passed; `any` matches the existing pattern in other mobile components
	private styles_: Record<string, StyleSheet.NamedStyles<any>>;

	public constructor(props: NoteListProps) {
		super(props);

		this.state = {
			items: [],
			selectedItemIds: [],
		};
		this.rootRef_ = null;
		this.styles_ = {};

		this.createNotebookButton_click = this.createNotebookButton_click.bind(this);
	}

	private styles() {
		const themeId = this.props.themeId;
		const theme = themeStyle(themeId);

		if (this.styles_[themeId]) return this.styles_[themeId];
		this.styles_ = {};

		const styles = {
			noItemMessage: {
				paddingLeft: theme.marginLeft,
				paddingRight: theme.marginRight,
				paddingTop: theme.marginTop,
				paddingBottom: theme.marginBottom,
				fontSize: theme.fontSize,
				color: theme.color,
				textAlign: 'center',
			},
			noNotebookView: {

			},
		};

		this.styles_[themeId] = StyleSheet.create(styles);
		return this.styles_[themeId];
	}

	private createNotebookButton_click() {
		this.props.dispatch({
			type: 'NAV_GO',
			routeName: 'Folder',
			folderId: null,
		});
	}

	public UNSAFE_componentWillReceiveProps(newProps: NoteListProps) {
		// Make sure scroll position is reset when switching from one folder to another or to a tag list.
		if (this.rootRef_ && (newProps.notesSource !== this.props.notesSource || newProps.noteTypeFilter !== this.props.noteTypeFilter)) {
			this.rootRef_.scrollToOffset({ offset: 0, animated: false });
		}
	}

	private filteredItems() {
		const { items, noteTypeFilter } = this.props;
		if (noteTypeFilter === 'note') return items.filter(item => !item.is_todo);
		if (noteTypeFilter === 'todo') return items.filter(item => !!item.is_todo);
		return items;
	}

	public render() {
		const items = this.filteredItems();

		// `enableEmptySections` is to fix this warning: https://github.com/FaridSafi/react-native-gifted-listview/issues/39

		if (items.length) {
			return <FlatList
				ref={ref => { this.rootRef_ = ref; }}
				data={items}
				renderItem={({ item, index }) => <NoteItem note={item} index={index} />}
				keyExtractor={item => item.id}
			/>;
		} else {
			if (!Folder.atLeastOneRealFolderExists(this.props.folders)) {
				const noItemMessage = _('You currently have no notebooks.');
				return (
					<View style={this.styles().noNotebookView}>
						<Text style={this.styles().noItemMessage}>{noItemMessage}</Text>
						<Button title={_('Create a notebook')} onPress={this.createNotebookButton_click} />
					</View>
				);
			} else {
				return <Text style={this.styles().noItemMessage}>
					{getEmptyFolderMessage(this.props.folders, this.props.selectedFolderId)}
				</Text>;
			}
		}
	}
}


const NoteList = connect((state: AppState) => {
	return {
		items: state.notes,
		folders: state.folders,
		notesSource: state.notesSource,
		noteTypeFilter: state.settings['notes.typeFilter'],
		themeId: state.settings.theme,
		noteSelectionEnabled: state.noteSelectionEnabled,
		selectedFolderId: state.selectedFolderId,
	};
})(NoteListComponent);

export default NoteList;

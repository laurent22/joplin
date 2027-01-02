import * as React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, useWindowDimensions, View } from 'react-native';
import { IconButton } from 'react-native-paper';
import { _ } from '@joplin/lib/locale';
import useAsyncEffect from '@joplin/lib/hooks/useAsyncEffect';
import Setting from '@joplin/lib/models/Setting';
import { NoteEntity } from '@joplin/lib/services/database/types';
import PerFolderSortOrderService from '@joplin/lib/services/sortOrder/PerFolderSortOrderService';
import useSafeAreaPadding from '../../../utils/hooks/useSafeAreaPadding';
import { themeStyle } from '../../global-style';
import Icon from '../../Icon';
import Modal from '../../Modal';
import TextButton, { ButtonType } from '../../buttons/TextButton';

interface Props {
	themeId: number;
	visible: boolean;
	folderId: string;
	showOwnSortOrder: boolean;
	loadNotes: (showCompletedTodos: boolean)=> Promise<NoteEntity[]>;
	onDismiss: ()=> void;
}

interface Filters {
	noteType: string;
	uncompletedTodosOnTop: boolean;
	showCompletedTodos: boolean;
	sortField: string;
	sortReverse: boolean;
	ownSortOrder: boolean;
}

const currentFilters = (folderId: string) => ({
	noteType: Setting.value('notes.typeFilter'),
	uncompletedTodosOnTop: Setting.value('uncompletedTodosOnTop'),
	showCompletedTodos: Setting.value('showCompletedTodos'),
	sortField: Setting.value('notes.sortOrder.field'),
	sortReverse: Setting.value('notes.sortOrder.reverse'),
	ownSortOrder: !!PerFolderSortOrderService.isSet(folderId),
});

const defaultFilters = () => ({
	noteType: Setting.settingMetadata('notes.typeFilter').value as string,
	uncompletedTodosOnTop: Setting.settingMetadata('uncompletedTodosOnTop').value as boolean,
	showCompletedTodos: Setting.settingMetadata('showCompletedTodos').value as boolean,
	sortField: Setting.settingMetadata('notes.sortOrder.field').value as string,
	sortReverse: Setting.settingMetadata('notes.sortOrder.reverse').value as boolean,
});

const applyFilters = (folderId: string, previous: Filters, next: Filters) => {
	Setting.setValue('notes.typeFilter', next.noteType);
	Setting.setValue('uncompletedTodosOnTop', next.uncompletedTodosOnTop);
	Setting.setValue('showCompletedTodos', next.showCompletedTodos);

	// This must be first or the new sort order would be lost
	if (next.ownSortOrder !== previous.ownSortOrder) {
		PerFolderSortOrderService.set(folderId, next.ownSortOrder);
	}

	const current = currentFilters(folderId);
	if (next.sortField !== current.sortField || next.sortReverse !== current.sortReverse) {
		Setting.setValue('notes.sortOrder.field', next.sortField);
		Setting.setValue('notes.sortOrder.reverse', next.sortReverse);
		PerFolderSortOrderService.onSortOrderChange(folderId);
	}
};

const useStyles = (themeId: number) => {
	const { width: windowWidth } = useWindowDimensions();
	const safeAreaPadding = useSafeAreaPadding();

	return useMemo(() => {
		const theme = themeStyle(themeId);

		return StyleSheet.create({
			modalBackground: {
				justifyContent: 'flex-end',
				// Without this there is an empty space under the dialog
				paddingBottom: 0,
			},
			dialog: {
				flexShrink: 1,
				alignSelf: 'center',
				width: '100%',
				maxWidth: Math.min(windowWidth, 500),
				backgroundColor: theme.backgroundColor3,
				borderTopLeftRadius: 16,
				borderTopRightRadius: 16,
				paddingBottom: safeAreaPadding.paddingBottom,
			},
			header: {
				flexDirection: 'row',
				alignItems: 'center',
				paddingVertical: theme.marginSmall,
				paddingHorizontal: theme.marginExtraSmall,
			},
			headerSpacer: {
				width: 40,
			},
			closeButton: {
				margin: 0,
			},
			heading: {
				flex: 1,
				textAlign: 'center',
				color: theme.color,
				fontSize: theme.fontSizeLarger,
				fontWeight: '600',
			},
			scrollView: {
				flexGrow: 0,
				flexShrink: 1,
			},
			scrollViewContent: {
				padding: theme.margin,
				gap: theme.margin,
			},
			card: {
				backgroundColor: theme.backgroundColor,
				borderRadius: 16,
				paddingHorizontal: theme.margin,
				paddingVertical: theme.marginSmall,
			},
			cardTitle: {
				color: theme.color,
				fontSize: theme.fontSize,
				fontWeight: '600',
				paddingVertical: theme.marginSmall,
			},
			row: {
				flexDirection: 'row',
				alignItems: 'center',
				minHeight: 48,
				paddingVertical: theme.marginSmall,
				gap: theme.marginSmall,
			},
			rowDivider: {
				borderTopWidth: 1,
				borderTopColor: theme.dividerColor,
			},
			rowIcon: {
				color: theme.color,
				fontSize: 20,
			},
			rowLabel: {
				flex: 1,
				color: theme.color,
				fontSize: theme.fontSize,
			},
			rowLabelSelected: {
				color: theme.color4,
			},
			rowLabelDisabled: {
				opacity: theme.disabledOpacity,
			},
			count: {
				color: theme.colorFaded,
				fontSize: theme.fontSize,
			},
			checkbox: {
				color: theme.colorFaded,
				fontSize: 24,
			},
			selectedIcon: {
				color: theme.color4,
				fontSize: 24,
			},
			footer: {
				flexDirection: 'row',
				alignItems: 'center',
				padding: theme.margin,
				gap: theme.margin,
			},
			footerButton: {
				flex: 1,
				borderRadius: theme.borderRadius,
			},
			footerButtonContent: {
				minHeight: 48,
			},
			switchTrackOff: {
				color: theme.dividerColor,
			},
			switchTrackOn: {
				color: theme.color4,
			},
		});
	}, [themeId, windowWidth, safeAreaPadding]);
};

type Styles = ReturnType<typeof useStyles>;

interface TypeRowProps {
	styles: Styles;
	icon: string;
	label: string;
	count: number|null;
	checked: boolean;
	showDivider: boolean;
	onPress: ()=> void;
}

const TypeRow: React.FC<TypeRowProps> = ({ styles, icon, label, count, checked, showDivider, onPress }) => {
	return <Pressable
		style={[styles.row, showDivider && styles.rowDivider]}
		onPress={onPress}
		accessibilityRole='radio'
		accessibilityState={{ checked }}
		aria-checked={checked}
	>
		<Icon name={icon} style={styles.rowIcon} accessibilityLabel={null}/>
		<Text style={styles.rowLabel}>{label}</Text>
		<Text style={styles.count}>{count ?? ''}</Text>
		<Icon
			name={checked ? 'ionicon checkbox' : 'ionicon square-outline'}
			style={checked ? styles.selectedIcon : styles.checkbox}
			accessibilityLabel={null}
		/>
	</Pressable>;
};

interface SwitchRowProps {
	styles: Styles;
	label: string;
	value: boolean;
	disabled?: boolean;
	showDivider?: boolean;
	onChange: (value: boolean)=> void;
}

const SwitchRow: React.FC<SwitchRowProps> = ({ styles, label, value, disabled, showDivider, onChange }) => {
	return <View style={[styles.row, showDivider && styles.rowDivider]}>
		<Text style={[styles.rowLabel, disabled && styles.rowLabelDisabled]}>{label}</Text>
		<Switch
			value={value}
			disabled={disabled}
			onValueChange={onChange}
			trackColor={{ false: styles.switchTrackOff.color, true: styles.switchTrackOn.color }}
			accessibilityLabel={label}
		/>
	</View>;
};

interface SortRowProps {
	styles: Styles;
	label: string;
	selected: boolean;
	reverse: boolean|null;
	showDivider: boolean;
	onPress: ()=> void;
}

const SortRow: React.FC<SortRowProps> = ({ styles, label, selected, reverse, showDivider, onPress }) => {
	return <Pressable
		style={[styles.row, showDivider && styles.rowDivider]}
		onPress={onPress}
		accessibilityRole='radio'
		accessibilityState={{ checked: selected }}
		aria-checked={selected}
	>
		<Text style={[styles.rowLabel, selected && styles.rowLabelSelected]}>{label}</Text>
		{selected && reverse !== null && <Icon
			name={reverse ? 'ionicon arrow-up' : 'ionicon arrow-down'}
			style={styles.selectedIcon}
			accessibilityLabel={reverse ? _('Descending') : _('Ascending')}
		/>}
	</Pressable>;
};

const FilterDialog: React.FC<Props> = ({ themeId, visible, folderId, showOwnSortOrder, loadNotes, onDismiss }) => {
	const styles = useStyles(themeId);
	const [filters, setFilters] = useState<Filters>(() => currentFilters(folderId));
	const [notes, setNotes] = useState<NoteEntity[]|null>(null);

	const updateFilters = useCallback((changes: Partial<Filters>) => {
		setFilters(previous => ({ ...previous, ...changes }));
	}, []);

	useEffect(() => {
		if (visible) setFilters(currentFilters(folderId));
	}, [visible, folderId]);

	useAsyncEffect(async event => {
		if (!visible) return;
		const newNotes = await loadNotes(filters.showCompletedTodos);
		if (!event.cancelled) setNotes(newNotes);
	}, [visible, loadNotes, filters.showCompletedTodos]);

	const counts = useMemo((): Record<string, number>|null => {
		if (!notes) return null;
		const todoCount = notes.filter(note => !!note.is_todo).length;
		return {
			all: notes.length,
			note: notes.length - todoCount,
			todo: todoCount,
		};
	}, [notes]);

	const onReset = useCallback(() => {
		updateFilters(defaultFilters());
	}, [updateFilters]);

	const onApply = useCallback(() => {
		applyFilters(folderId, currentFilters(folderId), filters);
		onDismiss();
	}, [folderId, filters, onDismiss]);

	const onSortFieldPress = (field: string) => {
		if (field === filters.sortField) {
			updateFilters({ sortReverse: !filters.sortReverse });
		} else {
			updateFilters({ sortField: field });
		}
	};

	const onOwnSortOrderChange = (value: boolean) => {
		updateFilters({ ownSortOrder: value });

		// Without this "Show" would also change the sort order of other folders
		if (!value && PerFolderSortOrderService.isSet(folderId)) {
			const shared = PerFolderSortOrderService.getShared();
			updateFilters({ sortField: shared.field, sortReverse: shared.reverse });
		}
	};

	const noteTypes = [
		{ id: 'all', icon: 'ionicon documents-outline', label: _('All notes') },
		{ id: 'note', icon: 'ionicon document-text-outline', label: _('Notes') },
		{ id: 'todo', icon: 'material file-send-outline', label: _('To-dos') },
	];

	const sortFields: Record<string, string> = {
		...Setting.enumOptions('notes.sortOrder.field'),
		user_updated_time: _('Date modified'),
		user_created_time: _('Date created'),
	};

	const todoOptionsDisabled = filters.noteType === 'note';

	return <Modal
		visible={visible}
		onClose={onDismiss}
		backgroundColor='rgba(0, 0, 0, 0.6)'
		modalBackgroundStyle={styles.modalBackground}
		containerStyle={styles.dialog}
		statusBarTranslucent
	>
		<View style={styles.header}>
			<View style={styles.headerSpacer}/>
			<Text style={styles.heading} role='heading'>{_('Filters')}</Text>
			<IconButton
				icon='close'
				iconColor={styles.heading.color}
				accessibilityLabel={_('Close')}
				onPress={onDismiss}
				style={styles.closeButton}
			/>
		</View>
		<ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollViewContent}>
			<View style={styles.card}>
				<Text style={styles.cardTitle} role='heading'>{_('Show')}</Text>
				{noteTypes.map((type, index) => <TypeRow
					key={type.id}
					styles={styles}
					icon={type.icon}
					label={type.label}
					count={counts ? counts[type.id] : null}
					checked={filters.noteType === type.id}
					showDivider={index > 0}
					onPress={() => updateFilters({ noteType: type.id })}
				/>)}
			</View>
			<View style={styles.card}>
				<SwitchRow
					styles={styles}
					label={_('Uncompleted to-dos on top')}
					value={filters.uncompletedTodosOnTop && !todoOptionsDisabled}
					disabled={todoOptionsDisabled}
					onChange={value => updateFilters({ uncompletedTodosOnTop: value })}
				/>
				<SwitchRow
					styles={styles}
					label={_('Completed to-dos')}
					value={filters.showCompletedTodos && !todoOptionsDisabled}
					disabled={todoOptionsDisabled}
					onChange={value => updateFilters({ showCompletedTodos: value })}
				/>
			</View>
			<View style={styles.card}>
				<Text style={styles.cardTitle} role='heading'>{_('Sort by')}</Text>
				{Object.keys(sortFields).map((field, index) => <SortRow
					key={field}
					styles={styles}
					label={sortFields[field]}
					selected={filters.sortField === field}
					reverse={field === 'order' ? null : filters.sortReverse}
					showDivider={index > 0}
					onPress={() => onSortFieldPress(field)}
				/>)}
				{showOwnSortOrder && <SwitchRow
					styles={styles}
					label={_('Use own sort order')}
					value={filters.ownSortOrder}
					showDivider={true}
					onChange={onOwnSortOrderChange}
				/>}
			</View>
		</ScrollView>
		<View style={styles.footer}>
			<TextButton
				type={ButtonType.Link}
				style={styles.footerButton}
				contentStyle={styles.footerButtonContent}
				onPress={onReset}
			>{_('Reset filters')}</TextButton>
			<TextButton
				type={ButtonType.Primary}
				style={styles.footerButton}
				contentStyle={styles.footerButtonContent}
				onPress={onApply}
			>{counts ? _('Show %d', counts[filters.noteType]) : _('Show')}</TextButton>
		</View>
	</Modal>;
};

export default FilterDialog;

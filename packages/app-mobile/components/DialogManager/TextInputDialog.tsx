import * as React from 'react';
import { Dialog, Surface, Text } from 'react-native-paper';
import { TextInputDialogData } from './types';
import { StyleSheet, ViewStyle } from 'react-native';
import { useCallback, useId, useMemo, useState } from 'react';
import PromptButton from './PromptButton';
import { _ } from '@joplin/lib/locale';
import TextInput from '../TextInput';
import { themeStyle } from '../global-style';

interface Props {
	dialog: TextInputDialogData;
	containerStyle: ViewStyle;
	themeId: number;
}

// Native modals are unmounted while the app is locked, so the text being edited is kept outside of the dialog
const drafts = new WeakMap<TextInputDialogData, string>();

const useStyles = (themeId: number) => {
	return useMemo(() => {
		const theme = themeStyle(themeId);
		return StyleSheet.create({
			dialogContent: {
				paddingBottom: theme.margin,
				paddingHorizontal: theme.margin,
			},
			dialogActions: {
				paddingBottom: theme.margin,
				paddingTop: 4,
				paddingHorizontal: theme.margin,
				gap: theme.marginMedium,
			},
			textInput: {
				borderBottomColor: theme.dividerColor,
				borderBottomWidth: 1,
				paddingLeft: 6,
				paddingBottom: 8,
			},
		});
	}, [themeId]);
};

const TextInputDialog: React.FC<Props> = ({ dialog, containerStyle, themeId }) => {
	const styles = useStyles(themeId);
	const [text, setText] = useState(drafts.get(dialog) ?? dialog.initialValue ?? '');
	const onChangeText = useCallback((value: string) => {
		drafts.set(dialog, value);
		setText(value);
	}, [dialog]);
	const labelId = useId();

	return (
		<Surface
			testID={'prompt-dialog'}
			style={containerStyle}
			key={dialog.key}
			elevation={1}
		>
			<Dialog.Content style={styles.dialogContent}>
				<Text
					variant='titleMedium'
					nativeID={labelId}
				>{dialog.message}</Text>
				<TextInput
					aria-labelledby={labelId}
					themeId={themeId}
					style={styles.textInput}
					value={text}
					onChangeText={onChangeText}
					secureTextEntry={dialog.secureTextEntry}
					autoCapitalize={dialog.secureTextEntry ? 'none' : undefined}
					// Underline styles are set via styles
					underlineColorAndroid='transparent'
				/>
			</Dialog.Content>
			<Dialog.Actions
				style={styles.dialogActions}
			>
				<PromptButton
					buttonSpec={{
						text: _('Cancel'),
						style: 'cancel',
						onPress: dialog.onDismiss,
					}}
					isMenu={false}
					themeId={themeId}
				/>
				<PromptButton
					buttonSpec={{
						text: _('OK'),
						onPress: () => dialog.onSubmit(text),
					}}
					isMenu={false}
					themeId={themeId}
				/>
			</Dialog.Actions>
		</Surface>
	);
};

export default TextInputDialog;

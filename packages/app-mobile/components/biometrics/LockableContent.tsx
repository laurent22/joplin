import * as React from 'react';
import { createContext, useContext } from 'react';
import { StyleSheet, View } from 'react-native';

const AppLockedContext = createContext(false);

// Native modals are displayed above the lock screen, so they should be hidden while the app is locked
export const useAppLocked = () => useContext(AppLockedContext);

interface Props {
	locked: boolean;
	children: React.ReactNode;
}

const styles = StyleSheet.create({
	container: {
		flex: 1,
	},
});

const LockableContent: React.FC<Props> = props => {
	return <AppLockedContext.Provider value={props.locked}>
		<View
			style={styles.container}
			importantForAccessibility={props.locked ? 'no-hide-descendants' : 'auto'}
			accessibilityElementsHidden={props.locked}
		>
			{props.children}
		</View>
	</AppLockedContext.Provider>;
};

export default LockableContent;

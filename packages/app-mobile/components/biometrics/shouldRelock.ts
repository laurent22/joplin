// A negative timeout means the app is only locked on startup
const shouldRelock = (backgroundedTime: number|null, now: number, timeoutSeconds: number) => {
	if (backgroundedTime === null || timeoutSeconds < 0) return false;
	return now - backgroundedTime >= timeoutSeconds * 1000;
};

export default shouldRelock;

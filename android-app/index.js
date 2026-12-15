import 'react-native-get-random-values';
import {AppRegistry} from 'react-native';
import BackgroundFetch from 'react-native-background-fetch';
import App from './App';
import {name as appName} from './app.json';
import {headlessSync} from './src/services/background';

AppRegistry.registerComponent(appName, () => App);
BackgroundFetch.registerHeadlessTask(async ({taskId, timeout}) => {
  if (timeout) return BackgroundFetch.finish(taskId);
  await headlessSync(taskId);
});

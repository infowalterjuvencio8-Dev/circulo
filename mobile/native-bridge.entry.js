import { App } from '@capacitor/app';
import { Geolocation } from '@capacitor/geolocation';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Network } from '@capacitor/network';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar } from '@capacitor/status-bar';
import { BackgroundGeolocation } from '@capgo/background-geolocation';

window.CirculoNativePlugins = Object.freeze({
  App,
  Geolocation,
  LocalNotifications,
  Network,
  SplashScreen,
  StatusBar,
  BackgroundGeolocation
});

window.dispatchEvent(new CustomEvent('circulo360:native-ready'));

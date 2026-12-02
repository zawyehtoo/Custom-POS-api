import './load-env';
import { config } from './config';
import { createApp } from './app';

void createApp().then((app) => app.listen(config.PORT));

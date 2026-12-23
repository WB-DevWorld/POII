// ADR-0027: every work-app adapter, by app. Adding an app is one adapter here and one member of WorkAppSettings.
import type { WorkApp } from '@poii/contracts';
import type { ConnectorAppPort } from '../ports/connector-app.js';
import { EmailConnectorApp } from './connector-email.js';
import { GithubConnectorApp } from './connector-github.js';
import { GoogleDriveConnectorApp } from './connector-google-drive.js';
import { JiraConnectorApp } from './connector-jira.js';
import { SlackConnectorApp } from './connector-slack.js';

export type ConnectorApps = Record<WorkApp, ConnectorAppPort>;

export const createConnectorApps = (): ConnectorApps => ({
  github: new GithubConnectorApp(), slack: new SlackConnectorApp(), jira: new JiraConnectorApp(), google_drive: new GoogleDriveConnectorApp(),
  email: new EmailConnectorApp(),
});

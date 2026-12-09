// Runs the whole site as one Netlify function. Static files in /public are served by the CDN first.
import serverless from 'serverless-http';
import { withLambda } from '@netlify/aws-lambda-compat';
import app from '../../src/app.js';

// Use Netlify Database (Postgres) instead of the local SQLite file. Read when the first request arrives.
process.env.DB_BACKEND = 'netlify';

const handler = serverless(app, { binary: ['multipart/form-data', 'application/pdf'] });

export default withLambda((event, context) => handler(event, context));

export const config = {
  path: '/*',
  preferStatic: true,
};

// Entry for the Netlify function. build.mjs bundles this (with Express and every other
// dependency except pdf-parse) into dist/server.mjs, which netlify/functions/app.mjs loads.
import serverless from 'serverless-http';
import { withLambda } from '@netlify/aws-lambda-compat';
import app from '../src/app.js';

// Use Netlify Database (Postgres) instead of the local SQLite file. Read when the first request arrives.
process.env.DB_BACKEND = 'netlify';

const handler = serverless(app, { binary: ['multipart/form-data', 'application/pdf'] });

export default withLambda((event, context) => handler(event, context));

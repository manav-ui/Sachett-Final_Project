const app = require('./src/app');

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;

app.listen(port, host, () => {
  console.log(`Safety app server is running at http://${displayHost}:${port}`);
});
 
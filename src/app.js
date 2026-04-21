const express = require('express');
const path = require('path');
const qrRoutes = require('./routes/qr.routes');

const app = express();

app.set('trust proxy', true);

app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/assets', express.static(path.join(__dirname, 'assets')));

app.use(qrRoutes);

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, _next) => {
  console.error(err);
  const status = err.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
  const message =
    status === 500 ? 'Internal server error' : err.message || 'Request failed';
  res.status(status).json({ error: message });
});

module.exports = app;

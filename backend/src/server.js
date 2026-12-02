const { createApp } = require('./app');
const port = process.env.PORT || 4000;
createApp().listen(port, '0.0.0.0', () => console.log(`Backend running on http://0.0.0.0:${port}`));

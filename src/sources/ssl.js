import tls from 'node:tls';

export function checkSsl(domain) {
  return new Promise((resolve) => {
    const socket = tls.connect(
      { host: domain, port: 443, servername: domain, timeout: 10000, rejectUnauthorized: false },
      () => {
        const cert = socket.getPeerCertificate();
        const authorized = socket.authorized;
        socket.end();
        if (!cert || !cert.valid_to) return resolve({ days: null, validTo: null, valid: false });
        const validTo = new Date(cert.valid_to);
        const days = Math.floor((validTo - Date.now()) / 86400000);
        resolve({ days, validTo: validTo.toISOString().slice(0, 10), valid: authorized });
      }
    );
    socket.on('error', () => resolve({ days: null, validTo: null, valid: false }));
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ days: null, validTo: null, valid: false });
    });
  });
}

import tls from 'node:tls';

export function checkSsl(domain) {
  return new Promise(resolve => {
    const socket = tls.connect(
      { host: domain, port: 443, servername: domain, timeout: 10000 },
      () => {
        const cert = socket.getPeerCertificate();
        socket.end();
        if (!cert || !cert.valid_to) return resolve({ days: null, validTo: null });
        const validTo = new Date(cert.valid_to);
        const days = Math.floor((validTo - Date.now()) / 86400000);
        resolve({ days, validTo: validTo.toISOString().slice(0, 10) });
      }
    );
    socket.on('error', () => resolve({ days: null, validTo: null }));
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ days: null, validTo: null });
    });
  });
}

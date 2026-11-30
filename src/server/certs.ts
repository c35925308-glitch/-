// iPhone HTTPS 연결용 로컬 인증 기관(CA)과 서버 인증서 생성.
// iPhone에서 마이크를 쓰려면 HTTPS가 필요하다. CA 인증서를 iPhone에 한 번 설치/신뢰하면 된다.
import forge from 'node-forge';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces, hostname } from 'node:os';

export interface CertBundle { key: string; cert: string; caCertPem: string; caCertDer: Buffer; ips: string[] }

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  return out;
}

function makeCert(subjectCN: string, issuer: forge.pki.Certificate | null, issuerKey: forge.pki.rsa.PrivateKey | null, isCA: boolean, altNames: any[], years: number) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(15));
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + years * 365 * 86400000);
  const attrs = [{ name: 'commonName', value: subjectCN }, { name: 'organizationName', value: 'ASTRA JARVIS AI (local)' }];
  cert.setSubject(attrs);
  cert.setIssuer(issuer ? issuer.subject.attributes : attrs);
  const ext: any[] = [
    { name: 'basicConstraints', cA: isCA, critical: true },
    { name: 'keyUsage', keyCertSign: isCA, cRLSign: isCA, digitalSignature: true, keyEncipherment: !isCA, critical: true },
  ];
  if (!isCA) ext.push({ name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames });
  ext.push({ name: 'subjectKeyIdentifier' });
  cert.setExtensions(ext);
  cert.sign(issuerKey ?? keys.privateKey, forge.md.sha256.create());
  return { cert, keys };
}

/** CA는 한 번만 만들고, 서버 인증서는 IP가 바뀌면 다시 만든다 (iOS 제한: 825일 이하) */
export function ensureCertificates(dir: string, extraHosts: string[] = []): CertBundle {
  mkdirSync(dir, { recursive: true });
  const caKeyF = join(dir, 'jarvis-ca.key');
  const caCertF = join(dir, 'jarvis-ca.crt');
  let caCert: forge.pki.Certificate;
  let caKey: forge.pki.rsa.PrivateKey;
  if (existsSync(caKeyF) && existsSync(caCertF)) {
    caCert = forge.pki.certificateFromPem(readFileSync(caCertF, 'utf8'));
    caKey = forge.pki.privateKeyFromPem(readFileSync(caKeyF, 'utf8')) as forge.pki.rsa.PrivateKey;
  } else {
    const ca = makeCert('ASTRA JARVIS Local CA', null, null, true, [], 10);
    caCert = ca.cert; caKey = ca.keys.privateKey;
    writeFileSync(caKeyF, forge.pki.privateKeyToPem(caKey), { mode: 0o600 });
    writeFileSync(caCertF, forge.pki.certificateToPem(caCert));
  }
  const ips = lanAddresses();
  const hosts = [...new Set(['localhost', hostname(), ...extraHosts.filter(Boolean)])];
  const sig = JSON.stringify({ ips, hosts });
  const srvKeyF = join(dir, 'server.key');
  const srvCertF = join(dir, 'server.crt');
  const sigF = join(dir, 'server.sig');
  let needNew = !(existsSync(srvKeyF) && existsSync(srvCertF) && existsSync(sigF) && readFileSync(sigF, 'utf8') === sig);
  if (!needNew) {
    const c = forge.pki.certificateFromPem(readFileSync(srvCertF, 'utf8'));
    if (c.validity.notAfter.getTime() - Date.now() < 30 * 86400000) needNew = true;
  }
  if (needNew) {
    const alt = [...hosts.map((h) => ({ type: 2, value: h })), { type: 7, ip: '127.0.0.1' }, ...ips.map((ip) => ({ type: 7, ip }))];
    const srv = makeCert('ASTRA JARVIS', caCert, caKey, false, alt, 2);
    writeFileSync(srvKeyF, forge.pki.privateKeyToPem(srv.keys.privateKey), { mode: 0o600 });
    writeFileSync(srvCertF, forge.pki.certificateToPem(srv.cert) + forge.pki.certificateToPem(caCert));
    writeFileSync(sigF, sig);
  }
  const caCertPem = forge.pki.certificateToPem(caCert);
  const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(caCert)).getBytes(), 'binary');
  return { key: readFileSync(srvKeyF, 'utf8'), cert: readFileSync(srvCertF, 'utf8'), caCertPem, caCertDer: der, ips };
}

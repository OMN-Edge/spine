import { describe, expect, it } from 'vitest';
import { isCmrAddress, lookUpCmsr, readCmsrResult, registerLink, sameName } from '../practices/register.js';

/**
 * The register step of a practice (docs/doctors.md, SECURITY.md M-60): the dentists' register's answer is read only when it is one entry for exactly the
 * number asked; a name matches whatever its accents, case and order; a physician's address must be the physicians' register's own. The page below is in
 * the shape the register answers with, with an invented doctor.
 */
const ONE = `<div class="alert alert-info text-center">Rezultate găsite: <strong>1</strong></div>
        <div class="card p-3 shadow-sm">
          <p>#1 <strong>MUREŞAN</strong> IOANA-MARIA</p>
          <p>Nr Registru: <b>40172236</b> | Colegiu: <b>CMS Cluj</b></p>
          <p>Status: <b>activ</b></p>
          <p>Grad: <b></b> | Specialitate: <b>Endodonție</b> | Competenta: <b></b></p>
        </div>`;

describe('the register step', () => {
  it('reads one entry for exactly the number asked, and nothing else', () => {
    expect(readCmsrResult(ONE, '40172236')).toEqual({ name: 'MUREŞAN IOANA-MARIA', number: '40172236', college: 'CMS Cluj', status: 'activ', specialty: 'Endodonție' });
    expect(readCmsrResult(ONE, '40172237')).toBeNull();
    expect(readCmsrResult(`${ONE}${ONE.slice(ONE.indexOf('<div class="card'))}`, '40172236')).toBeNull();
    expect(readCmsrResult('<div class="alert alert-warning text-center">Nu s-au găsit rezultate.</div>', '40172236')).toBeNull();
  });

  it('matches a name whatever its accents, case and order, and needs the surname', () => {
    expect(sameName('Ioana-Maria Mureșan', 'MUREŞAN IOANA-MARIA')).toBe(true);
    expect(sameName('Mureșan Ioana Maria', 'MUREŞAN IOANA-MARIA')).toBe(true);
    expect(sameName('Ioana Popescu', 'MUREŞAN IOANA-MARIA')).toBe(false);
    expect(sameName('Ioana', 'MUREŞAN IOANA-MARIA')).toBe(false);
    // Given names alone are not enough: the register's surname is one of the words.
    expect(sameName('Ioana Maria', 'MUREŞAN IOANA-MARIA')).toBe(false);
  });

  it('takes a physician’s address only from the physicians’ register', () => {
    expect(isCmrAddress('https://regmed.cmr.ro/public/avizari/documente?docTip=aviz&docId=x1')).toBe(true);
    expect(isCmrAddress('http://regmed.cmr.ro/x')).toBe(false);
    expect(isCmrAddress('https://regmed.cmr.ro.example.com/x')).toBe(false);
    expect(isCmrAddress('https://user@regmed.cmr.ro/x')).toBe(false);
    expect(registerLink('cmr', '', 'https://evil.example/x')).toBe('https://regmed.cmr.ro/registrul-medicilor');
    expect(registerLink('cmsr', '40172236', null)).toBe('https://cmsr.ro/membri2/');
  });

  it('asks the register once for a well-formed number, and answers null when it does not answer', async () => {
    const asked: string[] = [];
    const fetcher = async (url: string) => { asked.push(url); return new Response(ONE, { status: 200 }); };
    expect((await lookUpCmsr('40172236', fetcher))?.college).toBe('CMS Cluj');
    expect(asked).toEqual(['https://cmsr.ro/membri2/result.php?nume=&prenume=&colegiu=&cod_ru=40172236']);
    expect(await lookUpCmsr('4017&x=1', fetcher)).toBeNull();
    expect(asked).toHaveLength(1);
    expect(await lookUpCmsr('40172236', async () => new Response('', { status: 503 }))).toBeNull();
  });
});

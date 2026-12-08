/* Study-material intake: text files, PDF, DOCX, images and scanned PDFs (the AI reads those directly). */
(() => {
  const { $, el, loadLib } = QM;
  const files = [];                       // { name, kind: 'text'|'attachment', text?, mimeType?, data?, note }
  const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;
  const MAX_ATTACHMENTS = 6;
  const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
  const TEXT_EXTENSIONS = ['txt', 'md', 'csv', 'text'];

  const drop = $('drop'), picker = $('file');
  drop.addEventListener('click', () => picker.click());
  drop.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); picker.click(); } });
  picker.addEventListener('change', () => { addFiles(picker.files); picker.value = ''; });
  ['dragenter', 'dragover'].forEach(type => drop.addEventListener(type, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(type => drop.addEventListener(type, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));

  const toBase64 = buffer => {
    let binary = '';
    const bytes = new Uint8Array(buffer), chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(binary);
  };

  /* Shrinks large photos so they upload quickly. */
  async function imageToAttachment(file, mimeType) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    return { mimeType: 'image/jpeg', data: toBase64(await blob.arrayBuffer()) };
  }

  async function readPdf(file) {
    const source = await loadLib('pdf');
    pdfjsLib.GlobalWorkerOptions.workerSrc = source.worker;
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer.slice(0)), isEvalSupported: false }).promise;
    let text = '';
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p), content = await page.getTextContent();
      text += content.items.map(item => item.str + (item.hasEOL ? '\n' : ' ')).join('') + '\n\n';
      if (text.length > 250000) break;
    }
    const looksScanned = text.replace(/\s+/g, '').length < 40 * Math.max(1, pdf.numPages);
    return { text, looksScanned, buffer, pages: pdf.numPages };
  }

  const attachmentBytes = () => files.filter(f => f.kind === 'attachment').reduce((sum, f) => sum + f.data.length * 0.75, 0);

  async function addFiles(list) {
    const problems = [], title = drop.querySelector('.dz-title'), original = title.textContent;
    $('fmsg').classList.add('hide'); title.textContent = 'Reading files…';
    for (const file of list) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      try {
        if (IMAGE_TYPES[ext]) {
          if (files.filter(f => f.kind === 'attachment').length >= MAX_ATTACHMENTS) throw new Error(`Up to ${MAX_ATTACHMENTS} images or scanned PDFs at a time.`);
          const attachment = await imageToAttachment(file, IMAGE_TYPES[ext]);
          files.push({ name: file.name, kind: 'attachment', ...attachment, note: 'Image · the AI will read it' });
        } else if (ext === 'pdf') {
          const pdf = await readPdf(file);
          if (!pdf.looksScanned) { files.push({ name: file.name, kind: 'text', text: pdf.text, note: pdf.text.trim().split(/\s+/).length.toLocaleString() + ' words' }); }
          else {
            if (file.size > MAX_ATTACHMENT_BYTES || attachmentBytes() + file.size > MAX_ATTACHMENT_BYTES) throw new Error('Scanned PDF is too large (limit 12 MB).');
            files.push({ name: file.name, kind: 'attachment', mimeType: 'application/pdf', data: toBase64(pdf.buffer), note: `Scanned PDF · ${pdf.pages} pages · the AI will read it` });
          }
        } else if (ext === 'docx') {
          await loadLib('mammoth');
          const text = (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value;
          if (!text.trim()) throw new Error('empty');
          files.push({ name: file.name, kind: 'text', text, note: text.trim().split(/\s+/).length.toLocaleString() + ' words' });
        } else if (TEXT_EXTENSIONS.includes(ext)) {
          const text = await file.text();
          if (!text.trim()) throw new Error('empty');
          files.push({ name: file.name, kind: 'text', text, note: text.trim().split(/\s+/).length.toLocaleString() + ' words' });
        } else throw new Error('Unsupported file type');
      } catch (error) { problems.push(file.name + (error.message && error.message.length > 5 ? ` (${error.message})` : '')); }
    }
    title.textContent = original; renderFiles();
    if (problems.length) { $('fmsg').textContent = 'Could not read: ' + problems.join('; ') + '.'; $('fmsg').classList.remove('hide'); }
  }

  function renderFiles() {
    $('chips').replaceChildren(...files.map((file, index) => {
      const card = el('div', 'file');
      const ext = el('span', 'ext', file.name.split('.').pop().slice(0, 4).toUpperCase());
      const info = el('div', 'fi');
      info.append(el('div', 'fn', file.name), el('div', 'fm', file.note));
      const remove = el('button', '', 'Remove'); remove.type = 'button'; remove.setAttribute('aria-label', 'Remove ' + file.name);
      remove.addEventListener('click', () => { files.splice(index, 1); renderFiles(); });
      card.append(ext, info, remove); return card;
    }));
    window.dispatchEvent(new Event('files-change'));
  }

  window.QuizFiles = {
    getText: () => files.filter(f => f.kind === 'text').map(f => '### ' + f.name + '\n' + f.text).join('\n\n'),
    getAttachments: () => files.filter(f => f.kind === 'attachment').map(f => ({ mimeType: f.mimeType, data: f.data })),
    getNames: () => files.map(f => f.name),
    count: () => files.length
  };
})();

document.addEventListener('DOMContentLoaded',()=>{
  const overlay=document.querySelector('.callback-overlay');
  if(overlay){
    const close=overlay.querySelector('.callback-close');
    const open=()=>{overlay.classList.add('is-open');overlay.setAttribute('aria-hidden','false');const first=overlay.querySelector('input');if(first)first.focus()};
    const shut=()=>{overlay.classList.remove('is-open');overlay.setAttribute('aria-hidden','true');if(location.hash==='#request-modal')history.replaceState(null,'',location.pathname+location.search)};
    document.querySelectorAll('a[href="#request-modal"]').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();open()}));
    close?.addEventListener('click',e=>{e.preventDefault();shut()});
    overlay.addEventListener('click',e=>{if(e.target===overlay)shut()});
    document.addEventListener('keydown',e=>{if(e.key==='Escape')shut()});
    if(location.hash==='#request-modal')open();
  }
  document.querySelectorAll('form[data-mail-form]').forEach(form=>{
    const status=form.querySelector('.form-status');
    const submit=form.querySelector('[type="submit"]');
    const honeypot=document.createElement('input');
    honeypot.type='text';honeypot.name='_website';honeypot.autocomplete='off';honeypot.tabIndex=-1;honeypot.setAttribute('aria-hidden','true');
    honeypot.style.cssText='position:absolute;left:-10000px;width:1px;height:1px;opacity:0';
    form.appendChild(honeypot);
    const started=document.createElement('input');started.type='hidden';started.name='_form_started';started.value=String(Math.floor(Date.now()/1000));form.appendChild(started);
    form.addEventListener('submit',async e=>{
      e.preventDefault();
      if(!form.reportValidity())return;
      if(status)status.textContent='Отправляем заявку…';
      if(submit){submit.disabled=true;submit.dataset.originalText=submit.textContent;submit.textContent='Отправка…'}
      const data=new FormData(form);
      data.set('_subject',form.dataset.subject||'Сообщение с сайта СТК-ЛИДЕР');
      try{
        const response=await fetch('send-form.php',{method:'POST',body:data,headers:{'Accept':'application/json'}});
        const result=await response.json();
        if(!response.ok||!result.ok)throw new Error(result.message||'Не удалось отправить заявку.');
        if(status)status.textContent=result.message||'Заявка отправлена.';
        form.reset();
      }catch(error){
        if(status)status.textContent=error.message||'Ошибка отправки. Позвоните нам: +7 (967) 008-88-18.';
      }finally{
        if(submit){submit.disabled=false;submit.textContent=submit.dataset.originalText||'Отправить'}
        started.value=String(Math.floor(Date.now()/1000));
      }
    });
  });
});
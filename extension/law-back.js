document.querySelectorAll('.btn-back, .breadcrumb-back').forEach(el => {
  el.addEventListener('click', e => {
    e.preventDefault();
    history.back();
  });
});

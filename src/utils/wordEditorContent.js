export const WORD_RASTER_IMAGE = /^data:image\/(?:png|jpeg|gif|bmp|webp|avif|x-icon);base64,[a-z\d+/=]+$/i

export function setWordEditorContent(editor, html) {
  const template = document.createElement('template')
  template.innerHTML = html
  const embeddedImages = new Map()

  for (const image of template.content.querySelectorAll('img')) {
    const source = image.getAttribute('src') || ''
    if (!WORD_RASTER_IMAGE.test(source)) {
      image.remove()
      continue
    }
    const placeholder = `urn:embedded-word-image:${embeddedImages.size}`
    embeddedImages.set(placeholder, source)
    image.setAttribute('src', placeholder)
  }

  if (!embeddedImages.size) {
    editor.setDocument(template.innerHTML)
    return
  }

  // The image extension skips data URLs during HTML parsing. Restore the
  // embedded bytes in the same transaction so the image stays in Word exports.
  editor.instance.chain().setContent(template.innerHTML).command(({ tr }) => {
    tr.doc.descendants((node, position) => {
      if (node.type.name !== 'image') return
      const source = embeddedImages.get(node.attrs.src)
      if (source) tr.setNodeMarkup(position, undefined, { ...node.attrs, src: source })
    })
    return true
  }).run()
}

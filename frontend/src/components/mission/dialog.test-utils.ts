/** jsdom does not implement the modal dialog methods. */
export function mockDialogMethods() {
  const prototype = HTMLDialogElement.prototype
  const names = ['showModal', 'close'] as const
  const descriptors = names.map((name) => Object.getOwnPropertyDescriptor(prototype, name))
  Object.defineProperties(prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '')
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute('open')
        this.dispatchEvent(new Event('close'))
      },
    },
  })
  return () => {
    names.forEach((name, i) => {
      const old = descriptors[i]
      if (old) Object.defineProperty(prototype, name, old)
      else Reflect.deleteProperty(prototype, name)
    })
  }
}

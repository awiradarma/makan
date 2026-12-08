import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import { AuthProvider, useAuth } from '@/contexts/AuthContext'

const h = vi.hoisted(() => ({
  authStateCb: null as null | ((u: any) => void),
  fns: {} as Record<string, ReturnType<typeof import('vitest').vi.fn>>,
}))

vi.mock('@/lib/firebase', () => ({ auth: { __auth: true }, googleProvider: { __google: true } }))
vi.mock('firebase/auth', () => {
  const f = (name: string, impl?: (...a: any[]) => any) => (h.fns[name] = vi.fn(impl))
  return {
    createUserWithEmailAndPassword: f('createUser', async () => ({})),
    signInWithEmailAndPassword: f('signIn', async () => ({})),
    signInWithPopup: f('popup', async () => ({})),
    signInWithRedirect: f('redirect', async () => ({})),
    getRedirectResult: f('redirectResult', async () => null),
    setPersistence: f('setPersistence', async () => {}),
    browserLocalPersistence: { __persistence: 'local' },
    signOut: f('signOut', async () => {}),
    onAuthStateChanged: f('onAuthStateChanged', (_auth: unknown, cb: (u: any) => void) => {
      h.authStateCb = cb
      return h.fns.unsubscribe
    }),
  }
})

let ctx: ReturnType<typeof useAuth>
function Probe() {
  ctx = useAuth()
  return (
    <div>
      <span data-testid="loading">{String(ctx.loading)}</span>
      <span data-testid="user">{ctx.user ? (ctx.user as any).email : 'none'}</span>
    </div>
  )
}
const renderAuth = () =>
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>
  )

beforeEach(() => {
  h.authStateCb = null
  h.fns.unsubscribe = vi.fn()
  for (const k of Object.keys(h.fns)) if (k !== 'unsubscribe') h.fns[k].mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('AuthContext', () => {
  it('is loading until the first auth state callback', async () => {
    renderAuth()
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    act(() => h.authStateCb!(null))
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('user')).toHaveTextContent('none')
  })

  it('exposes the signed-in user', async () => {
    renderAuth()
    act(() => h.authStateCb!({ email: 'a@b.c', uid: 'u1' }))
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('a@b.c'))
  })

  it('enables local persistence and consumes pending redirect results on mount', () => {
    renderAuth()
    expect(h.fns.setPersistence).toHaveBeenCalledWith({ __auth: true }, { __persistence: 'local' })
    expect(h.fns.redirectResult).toHaveBeenCalledTimes(1)
  })

  it('swallows redirect result errors', async () => {
    h.fns.redirectResult.mockRejectedValueOnce(new Error('boom'))
    renderAuth()
    await waitFor(() => expect(console.error).toHaveBeenCalled())
  })

  it('unsubscribes from auth changes on unmount', () => {
    const { unmount } = renderAuth()
    unmount()
    expect(h.fns.unsubscribe).toHaveBeenCalled()
  })

  it('signs in with Google via popup', async () => {
    renderAuth()
    await ctx.signInWithGoogle()
    expect(h.fns.popup).toHaveBeenCalledWith({ __auth: true }, { __google: true })
    expect(h.fns.redirect).not.toHaveBeenCalled()
  })

  it('falls back to redirect when the popup is blocked', async () => {
    h.fns.popup.mockRejectedValueOnce({ code: 'auth/popup-blocked' })
    renderAuth()
    await ctx.signInWithGoogle()
    expect(h.fns.redirect).toHaveBeenCalledWith({ __auth: true }, { __google: true })
  })

  it('rethrows other Google sign-in errors without redirecting', async () => {
    h.fns.popup.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' })
    renderAuth()
    await expect(ctx.signInWithGoogle()).rejects.toMatchObject({ code: 'auth/popup-closed-by-user' })
    expect(h.fns.redirect).not.toHaveBeenCalled()
  })

  it('delegates email sign-in, sign-up and sign-out to Firebase', async () => {
    renderAuth()
    await ctx.signInWithEmail('a@b.c', 'pw')
    await ctx.signUpWithEmail('x@y.z', 'pw2')
    await ctx.signOut()
    expect(h.fns.signIn).toHaveBeenCalledWith({ __auth: true }, 'a@b.c', 'pw')
    expect(h.fns.createUser).toHaveBeenCalledWith({ __auth: true }, 'x@y.z', 'pw2')
    expect(h.fns.signOut).toHaveBeenCalledWith({ __auth: true })
  })

  it('propagates email sign-in failures to the caller', async () => {
    h.fns.signIn.mockRejectedValueOnce(new Error('wrong password'))
    renderAuth()
    await expect(ctx.signInWithEmail('a@b.c', 'bad')).rejects.toThrow('wrong password')
  })

  it('throws when useAuth is used outside the provider', () => {
    expect(() => render(<Probe />)).toThrow(/within AuthProvider/)
  })
})

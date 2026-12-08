import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const h = vi.hoisted(() => ({
  auth: {
    signInWithGoogle: null as any,
    signInWithEmail: null as any,
    signUpWithEmail: null as any,
  },
  toast: { success: null as any, error: null as any },
}))

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => h.auth }))
vi.mock('react-hot-toast', () => ({
  toast: {
    success: (...a: unknown[]) => h.toast.success(...a),
    error: (...a: unknown[]) => h.toast.error(...a),
  },
}))

import Login from '@/pages/Login'

beforeEach(() => {
  h.auth.signInWithGoogle = vi.fn().mockResolvedValue(undefined)
  h.auth.signInWithEmail = vi.fn().mockResolvedValue(undefined)
  h.auth.signUpWithEmail = vi.fn().mockResolvedValue(undefined)
  h.toast.success = vi.fn()
  h.toast.error = vi.fn()
})

const fill = async (email = 'a@b.co', password = 'secret12') => {
  await userEvent.type(screen.getByPlaceholderText('name@example.com'), email)
  await userEvent.type(screen.getByPlaceholderText('••••••••'), password)
}

describe('Login page', () => {
  it('starts in sign-in mode', () => {
    render(<Login />)
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument()
    expect(screen.getByText(/Welcome back/)).toBeInTheDocument()
  })

  it('submits email sign-in and shows a welcome toast', async () => {
    render(<Login />)
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }))
    expect(h.auth.signInWithEmail).toHaveBeenCalledWith('a@b.co', 'secret12')
    expect(h.toast.success).toHaveBeenCalledWith('Welcome back!')
  })

  it('toggles to sign-up and creates an account', async () => {
    render(<Login />)
    await userEvent.click(screen.getByRole('button', { name: 'Sign Up' }))
    expect(screen.getByRole('button', { name: 'Create Account' })).toBeInTheDocument()
    await fill('new@user.co', 'pw123456')
    await userEvent.click(screen.getByRole('button', { name: 'Create Account' }))
    expect(h.auth.signUpWithEmail).toHaveBeenCalledWith('new@user.co', 'pw123456')
    expect(h.auth.signInWithEmail).not.toHaveBeenCalled()
    expect(h.toast.success).toHaveBeenCalledWith('Account created!')
  })

  it('toggles back to sign-in', async () => {
    render(<Login />)
    await userEvent.click(screen.getByRole('button', { name: 'Sign Up' }))
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }))
    expect(screen.getByText(/Welcome back/)).toBeInTheDocument()
  })

  it('shows the Firebase error message as a toast when sign-in fails and re-enables the form', async () => {
    h.auth.signInWithEmail.mockRejectedValue(new Error('Firebase: wrong-password'))
    render(<Login />)
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Sign In' }))
    expect(h.toast.error).toHaveBeenCalledWith('Firebase: wrong-password')
    expect(h.toast.success).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled()
  })

  it('signs in with Google', async () => {
    render(<Login />)
    await userEvent.click(screen.getByRole('button', { name: /Sign in with Google/ }))
    expect(h.auth.signInWithGoogle).toHaveBeenCalledTimes(1)
  })

  it('shows a toast when Google sign-in fails', async () => {
    h.auth.signInWithGoogle.mockRejectedValue(new Error('popup closed'))
    render(<Login />)
    await userEvent.click(screen.getByRole('button', { name: /Sign in with Google/ }))
    expect(h.toast.error).toHaveBeenCalledWith('popup closed')
  })

  it('requires email and password (native validation)', () => {
    render(<Login />)
    expect(screen.getByPlaceholderText('name@example.com')).toBeRequired()
    expect(screen.getByPlaceholderText('••••••••')).toBeRequired()
  })
})

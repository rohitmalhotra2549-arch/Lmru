/**
 * Local demo authentication.
 *
 * IMPORTANT: this is NOT real authentication. No password is verified against
 * a server, no account leaves this browser. Any email + password combination
 * creates a local-only session so the app experience can be explored.
 * Replaced by Supabase Auth in a later phase.
 */

import type { AuthService } from '../interfaces';
import type { User } from '../../types';
import { nowISO, read, remove, uid, write } from './storage';

const USER_KEY = 'auth.user';
const ACCOUNTS_KEY = 'auth.accounts';

interface LocalAccount {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export class LocalAuthService implements AuthService {
  isDemoMode(): boolean {
    return true;
  }

  async signIn(email: string, password: string): Promise<User> {
    if (!email.trim() || !password) {
      throw new Error('Enter your email and a password to continue.');
    }
    const accounts = read<LocalAccount[]>(ACCOUNTS_KEY, []);
    const existing = accounts.find((a) => a.email.toLowerCase() === email.trim().toLowerCase());
    // No name is invented from the email address: if the user never gave us a
    // name, the app falls back to a neutral greeting.
    const user: User = existing
      ? { ...existing }
      : {
          id: uid('user'),
          name: '',
          email: email.trim(),
          createdAt: nowISO(),
        };
    if (!existing) {
      accounts.push({ id: user.id, name: user.name, email: user.email, createdAt: user.createdAt });
      if (!write(ACCOUNTS_KEY, accounts)) {
        throw new Error('This device refused to save the account. Free some space and try again.');
      }
    }
    if (!write(USER_KEY, user)) {
      throw new Error('This device refused to save the session. Free some space and try again.');
    }
    return user;
  }

  async signUp(name: string, email: string, password: string): Promise<User> {
    if (!name.trim()) throw new Error('Please enter your name.');
    if (!email.trim()) throw new Error('Please enter your email.');
    if (!password || password.length < 4) throw new Error('Password must be at least 4 characters.');
    const accounts = read<LocalAccount[]>(ACCOUNTS_KEY, []);
    if (accounts.some((a) => a.email.toLowerCase() === email.trim().toLowerCase())) {
      throw new Error('An account with this email already exists on this device (demo).');
    }
    const user: User = {
      id: uid('user'),
      name: name.trim(),
      email: email.trim(),
      createdAt: nowISO(),
    };
    accounts.push({ id: user.id, name: user.name, email: user.email, createdAt: user.createdAt });
    if (!write(ACCOUNTS_KEY, accounts)) {
      throw new Error('This device refused to save the account. Free some space and try again.');
    }
    if (!write(USER_KEY, user)) {
      throw new Error('This device refused to save the session. Free some space and try again.');
    }
    return user;
  }

  async signOut(): Promise<void> {
    remove(USER_KEY);
  }

  async getCurrentUser(): Promise<User | null> {
    return read<User | null>(USER_KEY, null);
  }
}

import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';

interface AuthState {
  authenticated: boolean;
  username: string | null;
  roles: string[];
  loading: boolean;
}

interface AuthContextType extends AuthState {
  login: () => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType>({
  authenticated: false,
  username: null,
  roles: [],
  loading: true,
  login: () => {},
  logout: () => {},
});

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [state, setState] = useState<AuthState>({
    authenticated: false,
    username: null,
    roles: [],
    loading: true,
  });

  const checkAuth = async () => {
    try {
      const res = await fetch('/auth/me');
      const data = await res.json();
      setState({
        authenticated: data.authenticated,
        username: data.username,
        roles: data.roles || [],
        loading: false,
      });
    } catch {
      setState(prev => ({ ...prev, loading: false }));
    }
  };

  useEffect(() => { checkAuth(); }, []);

  const login = () => { window.location.href = '/auth/login'; };
  const logout = () => { window.location.href = '/auth/logout'; };

  return (
    <AuthContext.Provider value={{ ...state, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);

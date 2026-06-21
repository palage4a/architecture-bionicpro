import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';

const ReportPage: React.FC = () => {
  const { authenticated, username, login, loading } = useAuth();
  const [downloadLoading, setDownloadLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const downloadReport = async () => {
    if (!username) {
      setError('Not authenticated');
      return;
    }
    try {
      setDownloadLoading(true);
      setError(null);
      setSuccess(false);

      const url = `/api/reports?user_id=${encodeURIComponent(username)}`;

      const response = await fetch(url, { credentials: 'include' });

      if (response.status === 401) {
        setError('Session expired. Please log in again.');
        login();
        return;
      }
      if (response.status === 403) {
        setError('Access denied. You can only download your own reports.');
        return;
      }
      if (response.status === 404) {
        setError('Report not ready yet. Data is updated daily at 02:00 AM.');
        return;
      }
      if (!response.ok) {
        const errData = await response.json().catch(() => null);
        setError(errData?.detail || `Server error: ${response.status}`);
        return;
      }

      const reportData = await response.json();
      const today = new Date().toISOString().split('T')[0];
      const fileName = `bionicpro-report-${username}-${today}.json`;

      const blob = new Blob([JSON.stringify(reportData, null, 2)], { type: 'application/json' });
      const urlBlob = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = urlBlob;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(urlBlob);
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloadLoading(false);
    }
  };

  if (loading) {
    return <div className="flex items-center justify-center min-h-screen bg-gray-100">Loading...</div>;
  }

  if (!authenticated) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-gray-100">
        <button
          onClick={login}
          className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
        >
          Login
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-gray-100">
      <div className="p-8 bg-white rounded-lg shadow-md">
        <h1 className="text-2xl font-bold mb-6">Usage Reports</h1>
        <p className="mb-4 text-gray-600">Welcome, {username}!</p>

        <button
          onClick={downloadReport}
          disabled={downloadLoading}
          className={`px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 ${
            downloadLoading ? 'opacity-50 cursor-not-allowed' : ''
          }`}
        >
          {downloadLoading ? 'Generating Report...' : 'Download Report'}
        </button>

        {success && (
          <div className="mt-4 p-3 bg-green-100 text-green-700 rounded">
            Report downloaded successfully!
          </div>
        )}
        {error && (
          <div className="mt-4 p-3 bg-red-100 text-red-700 rounded">
            {error}
          </div>
        )}
      </div>
    </div>
  );
};

export default ReportPage;

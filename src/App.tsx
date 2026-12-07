import React, { useState, useEffect } from 'react';
import { User, SchoolSettings } from './types';
import { api } from './services/api';
import { storageSync } from './services/storageSync';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { MobileBottomNav } from './components/MobileBottomNav';
import { QuickViolationModal } from './components/QuickViolationModal';
import { QuickRewardModal } from './components/QuickRewardModal';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { StudentsPage } from './pages/StudentsPage';
import { StudentDetailPage } from './pages/StudentDetailPage';
import { HalaqahPage } from './pages/HalaqahPage';
import { TeachersPage } from './pages/TeachersPage';
import { ViolationsMasterPage } from './pages/ViolationsMasterPage';
import { RecordsHistoryPage } from './pages/RecordsHistoryPage';
import { PositiveRecordsPage } from './pages/PositiveRecordsPage';
import { UserManagementPage } from './pages/UserManagementPage';
import { SettingsPage } from './pages/SettingsPage';
import { AuditLogPage } from './pages/AuditLogPage';
import { ParentPortalPage } from './pages/ParentPortalPage';
import { FirstTimePasswordModal } from './components/FirstTimePasswordModal';

export function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [settings, setSettings] = useState<SchoolSettings | null>(null);
  const [currentTab, setCurrentTab] = useState<string>('dashboard');
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);

  // Parent Portal state (accessible without login)
  const [showParentPortal, setShowParentPortal] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const urlParams = new URLSearchParams(window.location.search);
      return urlParams.has('nis') || urlParams.get('portal') === 'wali';
    }
    return false;
  });

  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false);
  const [isQuickRecordOpen, setIsQuickRecordOpen] = useState<boolean>(false);
  const [isQuickRewardOpen, setIsQuickRewardOpen] = useState<boolean>(false);
  const [appLoading, setAppLoading] = useState<boolean>(true);
  const [navSearchQuery, setNavSearchQuery] = useState<string>('');

  const handleUserUpdated = (updatedUser: User) => {
    setCurrentUser(updatedUser);
    const hasLocal = localStorage.getItem('halaqah_user') !== null;
    const hasSession = sessionStorage.getItem('halaqah_user') !== null;
    if (hasLocal || !hasSession) {
      localStorage.setItem('halaqah_user', JSON.stringify(updatedUser));
    }
    if (hasSession) {
      sessionStorage.setItem('halaqah_user', JSON.stringify(updatedUser));
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('halaqah_user');
    sessionStorage.removeItem('halaqah_user');
    setCurrentUser(null);
    setCurrentTab('dashboard');
    setSelectedStudentId(null);
  };

  const refreshActiveUserSession = async (userId: string) => {
    try {
      const res = await api.auth.refreshSession(userId);
      if (res?.user) {
        handleUserUpdated(res.user);
      }
    } catch (err: any) {
      if (err?.status === 404 || err?.status === 403) {
        handleLogout();
      }
    }
  };

  // Load user session, settings, and trigger multi-device server synchronization on mount
  useEffect(() => {
    let parsedUserId: string | null = null;
    const savedUser =
      localStorage.getItem('halaqah_user') || sessionStorage.getItem('halaqah_user');

    if (savedUser) {
      try {
        const parsed = JSON.parse(savedUser);
        setCurrentUser(parsed);
        parsedUserId = parsed?.id || null;
      } catch (err) {
        localStorage.removeItem('halaqah_user');
        sessionStorage.removeItem('halaqah_user');
      }
    }

    // Synchronize with server once on mount to ensure multi-device consistency
    storageSync.syncWithServer().finally(() => {
      loadSettings();
      if (parsedUserId) {
        refreshActiveUserSession(parsedUserId);
      }
    });
  }, []);

  // Re-sync currentUser session (teacherId, assignedHalaqahs, role, status) when master data changes
  useEffect(() => {
    if (!currentUser?.id) return;
    const handleDataChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ resource?: string }>).detail;
      const resource = detail?.resource;
      if (!resource || ['teachers', 'halaqah', 'users', 'all'].includes(resource)) {
        refreshActiveUserSession(currentUser.id);
      }
    };
    window.addEventListener('app:data-changed', handleDataChanged);
    return () => window.removeEventListener('app:data-changed', handleDataChanged);
  }, [currentUser?.id]);

  const loadSettings = async () => {
    try {
      const data = await api.settings.get();
      if (data.settings) {
        setSettings(data.settings);
        document.title = `${data.settings.app_name} - ${data.settings.school_name}`;
      }
    } catch (err) {
      console.error('Error fetching settings:', err);
    } finally {
      setAppLoading(false);
    }
  };

  const handleLoginSuccess = (user: User) => {
    setCurrentUser(user);
    setCurrentTab('dashboard');
  };

  const handleSelectStudent = (studentId: string) => {
    setSelectedStudentId(studentId);
    setCurrentTab('student_detail');
  };

  const handleBackToStudents = () => {
    setSelectedStudentId(null);
    setCurrentTab('students');
  };

  if (appLoading) {
    return (
      <div className="min-h-screen bg-navy-950 flex items-center justify-center">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 border-3 border-brand-500 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm font-bold text-white tracking-wider uppercase">
            Menyiapkan Sistem Halaqah...
          </p>
        </div>
      </div>
    );
  }

  // If not logged in, allow toggling between Staff Login and Parent Portal
  if (!currentUser) {
    if (showParentPortal) {
      return (
        <ParentPortalPage
          settings={settings}
          onBackToLogin={() => {
            setShowParentPortal(false);
            const url = new URL(window.location.href);
            url.searchParams.delete('portal');
            url.searchParams.delete('nis');
            window.history.replaceState({}, '', url.toString());
          }}
        />
      );
    }
    return (
      <Login
        onLoginSuccess={handleLoginSuccess}
        settings={settings}
        onOpenParentPortal={() => setShowParentPortal(true)}
      />
    );
  }

  // Mandatory first-time password change screen for newly created accounts
  if (currentUser && Boolean(currentUser.mustChangePassword || currentUser.must_change_password)) {
    return (
      <FirstTimePasswordModal
        currentUser={currentUser}
        settings={settings}
        onPasswordChanged={(updatedUser) => {
          handleUserUpdated(updatedUser);
        }}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0b0f19] saas-ambient-light dark:saas-ambient-dark text-slate-900 dark:text-slate-100 flex transition-colors duration-200 selection:bg-indigo-500 selection:text-white relative overflow-x-hidden">
      {/* Persistent Ambient Background Mesh Lighting for True Glassmorphism */}
      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        {/* Top-Left Glowing Violet/Purple Orb */}
        <div className="absolute -top-36 -left-36 w-[500px] h-[500px] rounded-full bg-gradient-to-br from-purple-600/25 via-indigo-600/20 to-transparent blur-[110px] dark:from-purple-600/35 dark:via-indigo-500/25" />

        {/* Top-Right Glowing Cyan/Sky Orb */}
        <div className="absolute -top-24 -right-24 w-[450px] h-[450px] rounded-full bg-gradient-to-bl from-cyan-400/25 via-blue-600/20 to-transparent blur-[110px] dark:from-cyan-500/30 dark:via-blue-600/25" />

        {/* Center Glowing Fuchsia/Indigo Bloom */}
        <div className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[550px] h-[380px] rounded-full bg-gradient-to-tr from-fuchsia-600/15 via-purple-600/15 to-transparent blur-[130px] dark:from-fuchsia-600/25 dark:via-purple-600/20" />

        {/* Bottom-Left Indigo/Emerald Bloom */}
        <div className="absolute -bottom-36 left-1/4 w-[500px] h-[500px] rounded-full bg-gradient-to-tr from-indigo-700/20 via-sky-600/15 to-transparent blur-[120px] dark:from-indigo-700/35 dark:via-sky-600/20" />
      </div>

      {/* Sidebar for Desktop (Fixed full height) & Mobile Drawer */}
      <Sidebar
        currentTab={currentTab}
        onSelectTab={(tab) => {
          setCurrentTab(tab);
          setSelectedStudentId(null);
        }}
        userRole={currentUser.role}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        onOpenQuickRecord={() => setIsQuickRecordOpen(true)}
        onOpenQuickReward={() => setIsQuickRewardOpen(true)}
        settings={settings}
        onSettingsUpdated={loadSettings}
        userName={currentUser.name}
      />

      {/* Main Content Shell (Smoothly offset by lg:pl-72 on desktop) */}
      <div className="flex-1 flex flex-col min-w-0 lg:pl-72 relative z-10">
        {/* Top Navbar */}
        <Navbar
          currentUser={currentUser}
          settings={settings}
          onLogout={handleLogout}
          onOpenQuickRecord={() => setIsQuickRecordOpen(true)}
          onOpenQuickReward={() => setIsQuickRewardOpen(true)}
          onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
          isSidebarOpen={isSidebarOpen}
          currentTab={currentTab}
          onSelectTab={(tab) => {
            setCurrentTab(tab);
            setSelectedStudentId(null);
          }}
          onSelectStudent={handleSelectStudent}
          onSettingsUpdated={loadSettings}
          searchQuery={navSearchQuery}
          onSearchChange={setNavSearchQuery}
          onSearchSubmit={(q) => {
            setNavSearchQuery(q);
            setSelectedStudentId(null);
            setCurrentTab('students');
          }}
        />

        {/* Page Content Container - Expanded Frame for Widescreen Ergonomics */}
        <main className="flex-1 w-full max-w-[1720px] mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4 sm:space-y-6 pb-24 lg:pb-12">
          {currentTab === 'dashboard' && (
            <Dashboard
              currentUser={currentUser}
              settings={settings}
              onOpenQuickRecord={() => setIsQuickRecordOpen(true)}
              onOpenQuickReward={() => setIsQuickRewardOpen(true)}
              onSelectTab={setCurrentTab}
              onSelectStudent={handleSelectStudent}
            />
          )}

          {currentTab === 'students' && (
            <StudentsPage
              currentUser={currentUser}
              onSelectStudent={handleSelectStudent}
              settings={settings}
              initialSearch={navSearchQuery}
            />
          )}

          {currentTab === 'student_detail' && selectedStudentId && (
            <StudentDetailPage
              studentId={selectedStudentId}
              onBack={handleBackToStudents}
              settings={settings}
            />
          )}

          {currentTab === 'halaqah' && (
            <HalaqahPage
              currentUser={currentUser}
              onSelectStudent={handleSelectStudent}
            />
          )}

          {currentTab === 'teachers' && (
            <TeachersPage currentUser={currentUser} />
          )}

          {(currentTab === 'violations_master' ||
            currentTab === 'violations_tahfizh' ||
            currentTab === 'violations_kesantrian' ||
            currentTab === 'violations_akademik') && (
            <ViolationsMasterPage
              currentUser={currentUser}
              initialDivision={
                currentTab === 'violations_tahfizh'
                  ? 'tahfizh'
                  : currentTab === 'violations_kesantrian'
                  ? 'kesantrian'
                  : currentTab === 'violations_akademik'
                  ? 'akademik'
                  : 'all'
              }
            />
          )}

          {(currentTab === 'records' ||
            currentTab === 'records_tahfizh' ||
            currentTab === 'records_kesantrian' ||
            currentTab === 'records_akademik') && (
            <RecordsHistoryPage
              currentUser={currentUser}
              settings={settings}
              onSelectStudent={handleSelectStudent}
              initialDivision={
                currentTab === 'records_tahfizh'
                  ? 'tahfizh'
                  : currentTab === 'records_kesantrian'
                  ? 'kesantrian'
                  : currentTab === 'records_akademik'
                  ? 'akademik'
                  : 'all'
              }
            />
          )}

          {(currentTab === 'rewards' ||
            currentTab === 'rewards_tahfizh' ||
            currentTab === 'rewards_kesantrian' ||
            currentTab === 'rewards_akademik') && (
            <PositiveRecordsPage
              currentUser={currentUser}
              settings={settings}
              onSelectStudent={handleSelectStudent}
              onOpenQuickReward={() => setIsQuickRewardOpen(true)}
              initialDivision={
                currentTab === 'rewards_tahfizh'
                  ? 'tahfizh'
                  : currentTab === 'rewards_kesantrian'
                  ? 'kesantrian'
                  : currentTab === 'rewards_akademik'
                  ? 'akademik'
                  : 'all'
              }
            />
          )}

          {currentTab === 'users' && currentUser.role === 'admin' && (
            <UserManagementPage
              currentUser={currentUser}
              onUserUpdated={handleUserUpdated}
            />
          )}

          {currentTab === 'settings' && currentUser.role === 'admin' && (
            <SettingsPage
              currentUser={currentUser}
              settings={settings}
              onSettingsUpdated={loadSettings}
            />
          )}

          {currentTab === 'audit' && currentUser.role === 'admin' && <AuditLogPage />}

          {['users', 'settings', 'audit'].includes(currentTab) && currentUser.role !== 'admin' && (
            <Dashboard
              currentUser={currentUser}
              settings={settings}
              onOpenQuickRecord={() => setIsQuickRecordOpen(true)}
              onOpenQuickReward={() => setIsQuickRewardOpen(true)}
              onSelectTab={setCurrentTab}
              onSelectStudent={handleSelectStudent}
            />
          )}

          {currentTab === 'parent_portal' && (
            <ParentPortalPage
              settings={settings}
              onBackToLogin={() => setCurrentTab('dashboard')}
              isStaffPreview={true}
            />
          )}
        </main>

        {/* Clean Subtle Footer */}
        <footer className="py-4 px-6 sm:px-8 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-[#0c162b]/80 text-xs text-slate-500 dark:text-slate-400 hidden sm:flex items-center justify-between transition-colors duration-200">
          <p className="font-medium text-slate-700 dark:text-slate-300">
            {settings?.school_name || "Pesantren Tahfizh Al-Qur'an"} • {settings?.app_name || "Sistem Poin Santri"}
          </p>
          <p className="text-slate-400 dark:text-slate-500 font-medium">
            Tahun Ajaran {settings?.current_academic_year || "2025/2026"} • Sistem Kedisiplinan Terpadu (Tahfizh, Kesantrian &amp; Akademik)
          </p>
        </footer>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <MobileBottomNav
        currentTab={currentTab}
        userRole={currentUser.role}
        onSelectTab={(tab) => {
          setCurrentTab(tab);
          setSelectedStudentId(null);
        }}
        onOpenQuickRecord={() => setIsQuickRecordOpen(true)}
      />

      {/* Quick Violation Modal (Floating / Opened Everywhere) */}
      <QuickViolationModal
        isOpen={isQuickRecordOpen}
        onClose={() => setIsQuickRecordOpen(false)}
        currentUser={currentUser}
        initialDivision={
          currentTab.includes('kesantrian')
            ? 'kesantrian'
            : currentTab.includes('akademik')
            ? 'akademik'
            : 'tahfizh'
        }
        onSuccess={() => {}}
        onViewHistory={(recordedDivision) => {
          const target = recordedDivision || (currentTab.includes('kesantrian') ? 'kesantrian' : currentTab.includes('akademik') ? 'akademik' : 'tahfizh');
          setCurrentTab(`records_${target}`);
        }}
      />

      {/* Quick Reward Modal (Floating / Catat Kebaikan Everywhere) */}
      <QuickRewardModal
        isOpen={isQuickRewardOpen}
        onClose={() => setIsQuickRewardOpen(false)}
        currentUser={currentUser}
        initialDivision={
          currentTab.includes('kesantrian')
            ? 'kesantrian'
            : currentTab.includes('akademik')
            ? 'akademik'
            : 'tahfizh'
        }
        onSuccess={() => {}}
        onViewHistory={(recordedDivision) => {
          const target = recordedDivision || (currentTab.includes('kesantrian') ? 'kesantrian' : currentTab.includes('akademik') ? 'akademik' : 'tahfizh');
          setCurrentTab(`rewards_${target}`);
        }}
      />
    </div>
  );
}

export default App;

// Gom API của giao diện kiểu Pancake dưới /api/pk. Mỗi khu một file, một tác tử sở hữu.
import { Hono } from 'hono';
import type { AppEnv } from '../../auth-middleware.js';
import { pkAutoInboxRoutes } from './auto-inbox.js';
import { pkAutomationRoutes } from './automation.js';
import { pkConversationRoutes } from './conversation.js';
import { pkDashboardRoutes } from './dashboard.js';
import { pkGoogleReviewRoutes } from './google-review-ask.js';
import { pkPostsRoutes } from './posts.js';
import { pkScoringRoutes } from './scoring.js';
import { pkSettingsRoutes } from './settings.js';
import { pkStatisticsRoutes } from './statistics.js';

export const pkRoutes = new Hono<AppEnv>();
pkRoutes.route('/dashboard', pkDashboardRoutes);
pkRoutes.route('/conversation', pkConversationRoutes);
pkRoutes.route('/settings', pkSettingsRoutes);
pkRoutes.route('/statistics', pkStatisticsRoutes);
pkRoutes.route('/posts', pkPostsRoutes);
pkRoutes.route('/scoring', pkScoringRoutes);
pkRoutes.route('/automation', pkAutomationRoutes);
pkRoutes.route('/google-review', pkGoogleReviewRoutes);
pkRoutes.route('/auto-inbox', pkAutoInboxRoutes);

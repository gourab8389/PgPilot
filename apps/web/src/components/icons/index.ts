/**
 * Icon convention for PG Pilot
 * ===========================
 *
 * Two icon sets, each with one job. Import icons from `@/components/icons`, never from the
 * packages directly, so the split stays consistent and easy to review.
 *
 * - Lucide (`lucide-react`) — UI controls and affordances: chevrons, menus, close, check,
 *   eye / eye-off, copy, external link, search, plus, more, spinners, alerts. Names are
 *   exported unchanged (e.g. `ChevronDown`, `Eye`).
 *
 * - Tabler (`@tabler/icons-react`) — product and feature concepts: databases, servers,
 *   storage buckets, security, members, keys, performance, audit log, settings sections.
 *   Names keep the `Icon` prefix (e.g. `IconDatabase`) so the two sets never get mixed up.
 *
 * Sizing: use Tailwind classes (`size-4` in controls, `size-5` in navigation, `size-6`+ for
 * feature illustrations). Decorative icons get `aria-hidden`; icon-only buttons need a label.
 *
 * shadcn/ui primitives in `components/ui` import Lucide directly; that generated code is the
 * only exception.
 */

// UI controls (Lucide)
export {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ExternalLink,
  File,
  FileText,
  Folder,
  FolderPlus,
  Globe,
  Image,
  Lock,
  Upload,
  Check,
  Copy,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Clock,
  Command as CommandKey,
  Eye,
  EyeOff,
  Laptop,
  LayoutGrid,
  List,
  Loader2,
  LogOut,
  Menu,
  Monitor,
  Moon,
  MoreHorizontal,
  Palette,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Pencil,
  Download,
  PanelLeft,
  Info,
  Trash2,
  UserMinus,
  X,
} from 'lucide-react';

// Product and feature icons (Tabler)
export {
  IconActivity,
  IconAlertTriangle,
  IconBraces,
  IconColumns,
  IconEye,
  IconFileExport,
  IconFunction,
  IconHistory,
  IconKeyboard,
  IconList,
  IconListNumbers,
  IconPlayerPlay,
  IconPlayerStop,
  IconPuzzle,
  IconSchema,
  IconTable,
  IconTextWrap,
  IconTypography,
  IconBookmark,
  IconBookmarkFilled,
  IconSitemap,
  IconShare,
  IconWand,
  IconBolt,
  IconBook,
  IconBucket,
  IconBuilding,
  IconCode,
  IconDatabase,
  IconDatabaseExport,
  IconHome,
  IconKey,
  IconListDetails,
  IconMailCheck,
  IconPlugConnected,
  IconServer,
  IconSettings,
  IconShieldCheck,
  IconTerminal2,
  IconTransfer,
  IconUser,
  IconUsers,
  IconUsersPlus,
  IconWorld,
} from '@tabler/icons-react';

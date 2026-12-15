import { createRouter, createWebHistory } from "vue-router";
import AdminDashboard from "../views/AdminDashboard.vue";
import LoginView from "../views/LoginView.vue";
import ChangePasswordView from "../views/ChangePasswordView.vue";
import { ADMIN_ROLES } from "../store/auth";

const router = createRouter({
  // "/" in development, "/admin/" behind the production reverse proxy
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: "/login",
      name: "login",
      component: LoginView,
    },
    {
      path: "/dashboard",
      name: "dashboard",
      component: AdminDashboard,
      meta: { requiresAuth: true, requiresAdmin: true },
    },
    {
      path: "/change-password",
      name: "change-password",
      component: ChangePasswordView,
      meta: { requiresAuth: true, requiresAdmin: true },
    },
    {
      path: "/:pathMatch(.*)*",
      name: "not-found",
      component: () => import("../views/NotFoundView.vue"),
    },
    {
      path: "/",
      redirect: "/dashboard",
    },
  ],
});

// Navigation guard
router.beforeEach((to, from, next) => {
  let user = null;
  try {
    user = JSON.parse(localStorage.getItem("admin_user"));
  } catch {
    // A corrupted saved login counts as not logged in
  }
  const isAuthenticated = !!user && !!user.id;

  if (to.matched.some((record) => record.meta.requiresAuth)) {
    if (!isAuthenticated) {
      next({ name: "login", query: { redirect: to.fullPath } });
    } else if (to.matched.some((record) => record.meta.requiresAdmin)) {
      if (ADMIN_ROLES.includes(user.role)) {
        next();
      } else {
        next({ name: "login" });
      }
    } else {
      next();
    }
  } else {
    next();
  }
});

export default router;

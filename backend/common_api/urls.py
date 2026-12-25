from django.urls import path

from .views import AdminCustomerDetailView, AdminCustomerSubscriptionView, AdminDashboardView, AdminLoginView, AdminPartnerStatusView, AdminReviewListView, AdminReviewModerationView, AdminSubscriptionManagementDetailView, AdminSubscriptionManagementView, AuthForgotPasswordView, AuthInitialPasswordChangeView, AuthLoginView, AuthRegisterView, AuthResetPasswordView, BusinessCategoryListView, CityListView, HealthView, PublicStatsView

urlpatterns = [
    path("health/", HealthView.as_view(), name="common-health"),
    path("public-stats/", PublicStatsView.as_view(), name="common-public-stats"),
    path("business-categories/", BusinessCategoryListView.as_view(), name="business-categories"),
    path("cities/", CityListView.as_view(), name="common-cities"),
    path("auth/login/", AuthLoginView.as_view(), name="common-auth-login"),
    path("auth/register/", AuthRegisterView.as_view(), name="common-auth-register"),
    path("auth/forgot-password/", AuthForgotPasswordView.as_view(), name="common-auth-forgot-password"),
    path("auth/reset-password/", AuthResetPasswordView.as_view(), name="common-auth-reset-password"),
    path("auth/initial-password-change/", AuthInitialPasswordChangeView.as_view(), name="common-auth-initial-password-change"),
    path("admin/login/", AdminLoginView.as_view(), name="admin-login"),
    path("admin/dashboard/", AdminDashboardView.as_view(), name="admin-dashboard"),
    path("admin/customers/<int:customer_id>/", AdminCustomerDetailView.as_view(), name="admin-customer-detail"),
    path("admin/customers/<int:customer_id>/subscription/", AdminCustomerSubscriptionView.as_view(), name="admin-customer-subscription"),
    path("admin/partners/<int:partner_id>/status/", AdminPartnerStatusView.as_view(), name="admin-partner-status"),
    path("admin/reviews/", AdminReviewListView.as_view(), name="admin-reviews"),
    path("admin/reviews/<int:review_id>/", AdminReviewModerationView.as_view(), name="admin-review-moderation"),
    path("admin/subscriptions/", AdminSubscriptionManagementView.as_view(), name="admin-subscriptions"),
    path("admin/subscriptions/<str:resource>/<int:item_id>/", AdminSubscriptionManagementDetailView.as_view(), name="admin-subscription-detail"),
]
